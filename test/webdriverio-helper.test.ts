// `extkitjs/webdriverio`: the same steps as the Selenium helper, driven here by a stand-in for WebdriverIO so no browser is needed.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import { launchWebdriverioFirefoxExtension, type WebdriverioBrowserLike, type WebdriverioLike } from "../src/webdriverio";

/** Build with the source CLI, so these tests do not depend on a built dist/. */
const CLI = [process.execPath, join(import.meta.dir, "..", "src", "cli.ts")];
// Every test builds a project by running the CLI, which takes a few seconds on a busy machine.
setDefaultTimeout(60_000);

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function fakeFirefox(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-wdio-bin-"));
  roots.push(root);
  const exe = join(root, "firefox", "firefox");
  await mkdir(join(root, "firefox"), { recursive: true });
  await writeFile(exe, "#!/bin/sh\n");
  await chmod(exe, 0o755);
  return exe;
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-wdio-proj-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "FF", version: "1.0.0", description: "d", browser_specific_settings: { gecko: { id: "wdio@extkit.test" } } } };\n`,
  );
  return dir;
}

function fakeWdio(options: { failInstall?: boolean } = {}) {
  const log = {
    remoteOptions: undefined as { logLevel?: string; capabilities: Record<string, any> } | undefined,
    envDuringRemote: {} as Record<string, string | undefined>,
    installed: [] as string[],
    visited: [] as string[],
    deleted: 0,
  };
  const browser: WebdriverioBrowserLike = {
    webExtensionInstall: async ({ extensionData }) => {
      if (options.failInstall) throw new Error("install failed");
      log.installed.push(extensionData.path);
      return { extension: "wdio@extkit.test" };
    },
    url: async (url) => void log.visited.push(url),
    deleteSession: async () => void log.deleted++,
  };
  const wdio: WebdriverioLike<WebdriverioBrowserLike> = {
    remote: async (remoteOptions) => {
      log.remoteOptions = remoteOptions as never;
      log.envDuringRemote = { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS, MOZ_HEADLESS: process.env.MOZ_HEADLESS };
      return browser;
    },
  };
  return { wdio, log };
}

test("it builds for Firefox, asks for a BiDi session with the add-on's address fixed, installs the add-on and opens its pages", async () => {
  const dir = await project();
  const exe = await fakeFirefox();
  const w = fakeWdio();
  const ext = await launchWebdriverioFirefoxExtension(w.wdio, { rootDir: dir, binary: exe, extkitCommand: CLI });
  expect(ext.geckoId).toBe("wdio@extkit.test");
  expect(ext.outDir).toContain("firefox-mv3");
  expect(ext.extensionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const caps = w.log.remoteOptions!.capabilities;
  expect(w.log.remoteOptions!.logLevel).toBe("error");
  expect(caps.browserName).toBe("firefox");
  expect(caps.webSocketUrl).toBe(true); // BiDi on: that is how the add-on is installed
  expect(caps["moz:firefoxOptions"].binary).toBe(exe);
  expect(caps["moz:firefoxOptions"].args).toEqual(["-headless"]);
  expect(JSON.parse(caps["moz:firefoxOptions"].prefs["extensions.webextensions.uuids"])).toEqual({ "wdio@extkit.test": ext.extensionId });
  expect(caps["moz:firefoxOptions"].prefs["extensions.webextOptionalPermissionPrompts"]).toBe(false);
  expect(caps["wdio:geckodriverOptions"]).toBeUndefined();
  // geckodriver starts Firefox with this process's environment, so system access is set while the session is made, then put back.
  expect(w.log.envDuringRemote.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS).toBe("1");
  expect(process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS).toBeUndefined();
  expect(w.log.installed).toEqual([ext.outDir]);
  await ext.openPage("/popup/index.html");
  expect(w.log.visited).toEqual([`moz-extension://${ext.extensionId}/popup/index.html`]);
  await ext.close();
  expect(w.log.deleted).toBe(1);
});

test("headless: false, a geckodriver path and a log level are passed on", async () => {
  const dir = await project();
  const w = fakeWdio();
  const ext = await launchWebdriverioFirefoxExtension(w.wdio, { rootDir: dir, binary: await fakeFirefox(), headless: false, geckodriverPath: "/opt/geckodriver", logLevel: "warn", extkitCommand: CLI });
  const caps = w.log.remoteOptions!.capabilities;
  expect(caps["moz:firefoxOptions"].args).toEqual([]);
  expect(w.log.envDuringRemote.MOZ_HEADLESS).toBeUndefined();
  expect(caps["wdio:geckodriverOptions"]).toEqual({ binary: "/opt/geckodriver" });
  expect(w.log.remoteOptions!.logLevel).toBe("warn");
  await ext.close();
});

test("if the add-on cannot be installed the session is ended and the error is passed on; a missing Firefox is reported", async () => {
  const dir = await project();
  const w = fakeWdio({ failInstall: true });
  await expect(launchWebdriverioFirefoxExtension(w.wdio, { rootDir: dir, binary: await fakeFirefox(), extkitCommand: CLI })).rejects.toThrow("install failed");
  expect(w.log.deleted).toBe(1);
  await expect(launchWebdriverioFirefoxExtension(fakeWdio().wdio, { rootDir: dir, binary: "/no/such/firefox" })).rejects.toThrow("not found");
});
