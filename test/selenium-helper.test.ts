// `extkitjs/selenium`: the same steps as the Puppeteer helper, driven here by a stand-in for Selenium so no browser is needed.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import { launchSeleniumFirefoxExtension, type SeleniumDriverLike, type SeleniumLike } from "../src/selenium";

/** Build with the source CLI, so these tests do not depend on a built dist/. */
const CLI = [process.execPath, join(import.meta.dir, "..", "src", "cli.ts")];
// Every test builds a project by running the CLI, which takes a few seconds on a busy machine.
setDefaultTimeout(60_000);

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function fakeFirefox(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-selenium-bin-"));
  roots.push(root);
  const exe = join(root, "firefox", "firefox");
  await mkdir(join(root, "firefox"), { recursive: true });
  await writeFile(exe, "#!/bin/sh\n");
  await chmod(exe, 0o755);
  return exe;
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-selenium-proj-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "FF", version: "1.0.0", description: "d", browser_specific_settings: { gecko: { id: "sel@extkit.test" } } } };\n`,
  );
  return dir;
}

/** A stand-in for Selenium that records how it was used, and what the environment looked like when the session was created. */
function fakeSelenium(options: { failInstall?: boolean; noService?: boolean } = {}) {
  const log = {
    binary: undefined as string | undefined,
    args: [] as string[],
    prefs: {} as Record<string, unknown>,
    browserName: undefined as string | undefined,
    serviceFor: undefined as string | undefined,
    envDuringBuild: {} as Record<string, string | undefined>,
    installed: [] as Array<{ path: string; temporary: boolean | undefined }>,
    visited: [] as string[],
    quit: 0,
  };
  const driver: SeleniumDriverLike = {
    installAddon: async (path, temporary) => {
      if (options.failInstall) throw new Error("install failed");
      log.installed.push({ path, temporary });
      return "id";
    },
    get: async (url) => void log.visited.push(url),
    quit: async () => void log.quit++,
  };
  class FirefoxOptions {
    setBinary(path: string) {
      log.binary = path;
      return this;
    }
    addArguments(...args: string[]) {
      log.args.push(...args);
      return this;
    }
    setPreference(name: string, value: string | number | boolean) {
      log.prefs[name] = value;
      return this;
    }
  }
  class Builder {
    forBrowser(name: string) {
      log.browserName = name;
      return this;
    }
    setFirefoxOptions() {
      return this;
    }
    setFirefoxService(service: unknown) {
      log.serviceFor = (service as { path: string }).path;
      return this;
    }
    async build() {
      log.envDuringBuild = { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS, MOZ_HEADLESS: process.env.MOZ_HEADLESS };
      return driver;
    }
  }
  class ServiceBuilder {
    constructor(readonly path?: string) {}
  }
  const selenium: SeleniumLike<SeleniumDriverLike> = {
    Builder: Builder as never,
    firefox: { Options: FirefoxOptions as never, ...(options.noService ? {} : { ServiceBuilder: ServiceBuilder as never }) },
  };
  return { selenium, log };
}

test("it builds for Firefox, starts it with the add-on's address fixed, installs the add-on and opens its pages", async () => {
  const dir = await project();
  const exe = await fakeFirefox();
  const s = fakeSelenium();
  const ext = await launchSeleniumFirefoxExtension(s.selenium, { rootDir: dir, binary: exe, extkitCommand: CLI });
  expect(ext.geckoId).toBe("sel@extkit.test");
  expect(ext.outDir).toContain("firefox-mv3");
  expect(ext.binary).toBe(exe);
  expect(ext.extensionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(s.log.browserName).toBe("firefox");
  expect(s.log.binary).toBe(exe);
  expect(s.log.args).toEqual(["-headless"]);
  expect(JSON.parse(String(s.log.prefs["extensions.webextensions.uuids"]))).toEqual({ "sel@extkit.test": ext.extensionId });
  expect(s.log.prefs["extensions.webextOptionalPermissionPrompts"]).toBe(false);
  // Firefox is started by geckodriver with this process's environment, so system access is set while the session is made, then put back.
  expect(s.log.envDuringBuild.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS).toBe("1");
  expect(process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS).toBeUndefined();
  expect(s.log.installed).toEqual([{ path: ext.outDir, temporary: true }]);
  await ext.openPage("/popup/index.html");
  expect(s.log.visited).toEqual([`moz-extension://${ext.extensionId}/popup/index.html`]);
  expect(ext.extensionUrl("options.html")).toBe(`moz-extension://${ext.extensionId}/options.html`);
  await ext.close();
  expect(s.log.quit).toBe(1);
});

test("headless: false shows a window, and a geckodriver path is passed to Selenium as a service", async () => {
  const dir = await project();
  const s = fakeSelenium();
  const ext = await launchSeleniumFirefoxExtension(s.selenium, { rootDir: dir, binary: await fakeFirefox(), headless: false, geckodriverPath: "/opt/geckodriver", extkitCommand: CLI });
  expect(s.log.args).toEqual([]);
  expect(s.log.envDuringBuild.MOZ_HEADLESS).toBeUndefined();
  expect(s.log.serviceFor).toBe("/opt/geckodriver");
  await ext.close();
});

test("a variable that was already set is put back, not removed", async () => {
  const dir = await project();
  process.env.MOZ_HEADLESS = "keep-me";
  try {
    const ext = await launchSeleniumFirefoxExtension(fakeSelenium().selenium, { rootDir: dir, binary: await fakeFirefox(), extkitCommand: CLI });
    expect(process.env.MOZ_HEADLESS).toBe("keep-me");
    await ext.close();
  } finally {
    delete process.env.MOZ_HEADLESS;
  }
});

test("if the add-on cannot be installed, the browser is quit and the error is passed on", async () => {
  const dir = await project();
  const s = fakeSelenium({ failInstall: true });
  await expect(launchSeleniumFirefoxExtension(s.selenium, { rootDir: dir, binary: await fakeFirefox(), extkitCommand: CLI })).rejects.toThrow("install failed");
  expect(s.log.quit).toBe(1);
});

test("a geckodriver path needs a Selenium that can take one, and a missing Firefox is reported", async () => {
  const dir = await project();
  await expect(
    launchSeleniumFirefoxExtension(fakeSelenium({ noService: true }).selenium, { rootDir: dir, binary: await fakeFirefox(), geckodriverPath: "/x", extkitCommand: CLI }),
  ).rejects.toThrow("cannot be given a geckodriver path");
  await expect(launchSeleniumFirefoxExtension(fakeSelenium().selenium, { rootDir: dir, binary: "/no/such/firefox" })).rejects.toThrow("not found");
});

test("outDir installs a folder that is already built without building, and firefoxPrefs are set but cannot override the ones the helper needs", async () => {
  const dir = await project();
  // Build once, as a CI job would, then hand the folder over: the helper must install it as it is.
  const first = await launchSeleniumFirefoxExtension(fakeSelenium().selenium, { rootDir: dir, binary: await fakeFirefox(), extkitCommand: CLI });
  const built = first.outDir;
  await first.close();
  const s = fakeSelenium();
  const ext = await launchSeleniumFirefoxExtension(s.selenium, {
    rootDir: dir,
    binary: await fakeFirefox(),
    outDir: built,
    firefoxPrefs: { "intl.accept_languages": "de", "extensions.webextOptionalPermissionPrompts": true },
    extkitCommand: ["/no/such/extkit"], // building would fail, so the folder must be used as it is
  });
  expect(ext.outDir).toBe(built);
  expect(s.log.installed).toEqual([{ path: built, temporary: true }]);
  expect(s.log.prefs["intl.accept_languages"]).toBe("de");
  expect(s.log.prefs["extensions.webextOptionalPermissionPrompts"]).toBe(false); // the helper's value wins
  await ext.close();
});
