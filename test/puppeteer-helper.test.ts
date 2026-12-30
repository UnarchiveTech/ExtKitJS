// `extkitjs/puppeteer`: the same steps as the Playwright helper, driven here by a stand-in for Puppeteer so no browser is needed.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import {
  launchPuppeteerExtension,
  type PuppeteerBrowserLike,
  type PuppeteerFirefoxLaunchOptions,
  type PuppeteerLaunchOptions,
  type PuppeteerPageLike,
  type PuppeteerTargetLike,
} from "../src/puppeteer";

/** Build with the source CLI, so these tests do not depend on a built dist/. */
const CLI = [process.execPath, join(import.meta.dir, "..", "src", "cli.ts")];

// Every test builds a project by running the CLI, which takes a few seconds on a busy machine.
setDefaultTimeout(60_000);

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function fakeChrome(folder: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-pptr-bin-"));
  roots.push(root);
  const exe = join(root, folder, "chrome");
  await mkdir(join(root, folder), { recursive: true });
  await writeFile(exe, "#!/bin/sh\n");
  await chmod(exe, 0o755);
  return exe;
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-pptr-proj-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  return dir;
}

const WORKER = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/background.js";
const target = (type: string, url: string): PuppeteerTargetLike => ({ type: () => type, url: () => url });

/** A page that records where it was sent. */
function fakePage(context: string | null = "ctx-1") {
  const visited: string[] = [];
  const page: PuppeteerPageLike & { visited: string[] } = {
    visited,
    goto: async (url) => void visited.push(url),
    mainFrame: () => ({ browsingContext: context === null ? undefined : { id: context } }),
    close: async () => undefined,
  };
  return page;
}

/** A stand-in for Puppeteer that records how it was launched. `late` makes the worker show up only after a wait. */
function fakePuppeteer(options: { late?: boolean } = {}) {
  const calls: PuppeteerLaunchOptions[] = [];
  const state = { closed: false, waited: false };
  const pages: Array<ReturnType<typeof fakePage>> = [];
  const browser: PuppeteerBrowserLike = {
    newPage: async () => {
      const page = fakePage();
      pages.push(page);
      return page;
    },
    targets: () => [target("page", "about:blank"), ...(options.late ? [] : [target("service_worker", WORKER)])],
    waitForTarget: async (predicate) => {
      state.waited = true;
      const t = target("service_worker", WORKER);
      expect(await predicate(t)).toBe(true);
      expect(await predicate(target("page", WORKER))).toBe(false);
      return t;
    },
    close: async () => {
      state.closed = true;
    },
  };
  return {
    calls,
    state,
    pages,
    puppeteer: {
      launch: async (launch: PuppeteerLaunchOptions | PuppeteerFirefoxLaunchOptions) => {
        calls.push(launch as PuppeteerLaunchOptions);
        return browser;
      },
    },
  };
}

test("it builds, launches Chrome with the extension and returns the id from the worker's address", async () => {
  const dir = await project();
  const exe = await fakeChrome("chrome-for-testing");
  const pp = fakePuppeteer();
  const ext = await launchPuppeteerExtension(pp.puppeteer, { rootDir: dir, binary: exe, extkitCommand: CLI });
  expect(ext.extensionId).toBe("abcdefghijklmnopabcdefghijklmnop");
  expect(ext.binary).toBe(exe);
  expect(existsSync(join(ext.outDir, "manifest.json"))).toBe(true);
  const call = pp.calls[0]!;
  expect(call.executablePath).toBe(exe);
  expect(call.headless).toBe(true);
  expect(call.args).toContain(`--load-extension=${ext.outDir}`);
  expect(call.args).toContain(`--disable-extensions-except=${ext.outDir}`);
  // Puppeteer adds --disable-extensions on its own, which would stop the extension from loading.
  expect(call.ignoreDefaultArgs).toContain("--disable-extensions");
  expect(existsSync(call.userDataDir)).toBe(true);
  expect(pp.state.waited).toBe(false);
  await ext.close();
  expect(pp.state.closed).toBe(true);
  expect(existsSync(call.userDataDir)).toBe(false); // the throwaway profile is removed
});

test("it waits for the worker when it has not started yet", async () => {
  const dir = await project();
  const pp = fakePuppeteer({ late: true });
  const ext = await launchPuppeteerExtension(pp.puppeteer, { rootDir: dir, binary: await fakeChrome("chromium"), extkitCommand: CLI });
  expect(pp.state.waited).toBe(true);
  expect(ext.extensionId).toBe("abcdefghijklmnopabcdefghijklmnop");
  await ext.close();
});

test("headless and extra arguments are passed through", async () => {
  const dir = await project();
  const pp = fakePuppeteer();
  const ext = await launchPuppeteerExtension(pp.puppeteer, { rootDir: dir, binary: await fakeChrome("chromium"), headless: false, args: ["--lang=de"], extkitCommand: CLI });
  expect(pp.calls[0]!.headless).toBe(false);
  expect(pp.calls[0]!.args).toContain("--lang=de");
  await ext.close();
});

test("Google Chrome is refused with a message that names Puppeteer, and no browser is started", async () => {
  const dir = await project();
  const pp = fakePuppeteer();
  const branded = await fakeChrome("Google Chrome");
  const failure = launchPuppeteerExtension(pp.puppeteer, { rootDir: dir, binary: branded });
  await expect(failure).rejects.toThrow("install-browser chrome");
  await expect(failure).rejects.toThrow("Puppeteer could not load");
  expect(pp.calls).toEqual([]);
});

test("a path that does not exist is reported, not replaced by another Chrome", async () => {
  const dir = await project();
  const pp = fakePuppeteer();
  await expect(launchPuppeteerExtension(pp.puppeteer, { rootDir: dir, binary: "/no/such/chrome" })).rejects.toThrow("not found");
  expect(pp.calls).toEqual([]);
});

test("if the browser fails to start, the profile folder is removed and the error is passed on", async () => {
  const dir = await project();
  let profile = "";
  const puppeteer = {
    launch: async (launch: PuppeteerLaunchOptions | PuppeteerFirefoxLaunchOptions): Promise<PuppeteerBrowserLike> => {
      profile = (launch as PuppeteerLaunchOptions).userDataDir;
      throw new Error("launch failed");
    },
  };
  await expect(launchPuppeteerExtension(puppeteer, { rootDir: dir, binary: await fakeChrome("chromium"), extkitCommand: CLI })).rejects.toThrow("launch failed");
  expect(existsSync(profile)).toBe(false);
});

test("if the worker never appears, the browser is closed and the profile removed", async () => {
  const dir = await project();
  let profile = "";
  const state = { closed: false };
  const puppeteer = {
    launch: async (launch: PuppeteerLaunchOptions | PuppeteerFirefoxLaunchOptions): Promise<PuppeteerBrowserLike> => {
      profile = (launch as PuppeteerLaunchOptions).userDataDir;
      return {
        newPage: async () => fakePage(),
        targets: () => [],
        waitForTarget: async () => {
          throw new Error("Waiting for target failed");
        },
        close: async () => {
          state.closed = true;
        },
      };
    },
  };
  await expect(launchPuppeteerExtension(puppeteer, { rootDir: dir, binary: await fakeChrome("chromium"), extkitCommand: CLI })).rejects.toThrow("Waiting for target failed");
  expect(state.closed).toBe(true);
  expect(existsSync(profile)).toBe(false);
});

test("Chrome: openPage opens a tab on a page of the extension", async () => {
  const dir = await project();
  const pp = fakePuppeteer();
  const ext = await launchPuppeteerExtension(pp.puppeteer, { rootDir: dir, binary: await fakeChrome("chromium"), extkitCommand: CLI });
  expect(ext.browserName).toBe("chrome");
  expect(ext.extensionUrl("/popup/index.html")).toBe("chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup/index.html");
  await ext.openPage("popup/index.html");
  expect(pp.pages[0]!.visited).toEqual(["chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup/index.html"]);
  await ext.close();
});

// --- Firefox ---------------------------------------------------------------------------------------------------------------

/** A stand-in Puppeteer for Firefox: records the launch, the install and the BiDi navigations. */
function fakeFirefoxPuppeteer(options: { noInstall?: boolean; noContext?: boolean } = {}) {
  const log = { launch: undefined as PuppeteerFirefoxLaunchOptions | undefined, installed: [] as string[], sent: [] as Array<{ method: string; params: Record<string, unknown> }>, closed: false };
  const browser: PuppeteerBrowserLike = {
    targets: () => [],
    waitForTarget: async () => {
      throw new Error("not used in Firefox");
    },
    newPage: async () => fakePage(options.noContext ? null : "ctx-9"),
    ...(options.noInstall ? {} : { installExtension: async (path: string) => void log.installed.push(path) }),
    connection: {
      send: async (method, params) => {
        log.sent.push({ method, params });
        return { type: "success" };
      },
    },
    close: async () => {
      log.closed = true;
    },
  };
  return {
    log,
    puppeteer: {
      launch: async (launch: PuppeteerLaunchOptions | PuppeteerFirefoxLaunchOptions) => {
        log.launch = launch as PuppeteerFirefoxLaunchOptions;
        return browser;
      },
    },
  };
}

async function firefoxProject(): Promise<string> {
  const dir = await project();
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "FF", version: "1.0.0", description: "d", browser_specific_settings: { gecko: { id: "ff@extkit.test" } } } };\n`,
  );
  return dir;
}

test("Firefox: it builds for Firefox, installs the add-on, and gives the address the pages will have", async () => {
  const dir = await firefoxProject();
  const exe = await fakeChrome("firefox");
  const ff = fakeFirefoxPuppeteer();
  const ext = await launchPuppeteerExtension(ff.puppeteer, { browser: "firefox", rootDir: dir, binary: exe, extkitCommand: CLI });
  expect(ext.browserName).toBe("firefox");
  expect(ext.geckoId).toBe("ff@extkit.test");
  expect(ext.extensionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(ext.outDir).toContain("firefox-mv3");
  expect(ff.log.installed).toEqual([ext.outDir]);
  const launch = ff.log.launch!;
  expect(launch.browser).toBe("firefox");
  expect(launch.executablePath).toBe(exe);
  expect(launch.headless).toBe(true);
  // The address is chosen here and told to Firefox, and Firefox may open the add-on's pages and is not asked about optional permissions.
  expect(JSON.parse(String(launch.extraPrefsFirefox["extensions.webextensions.uuids"]))).toEqual({ "ff@extkit.test": ext.extensionId });
  expect(launch.extraPrefsFirefox["extensions.webextOptionalPermissionPrompts"]).toBe(false);
  expect(launch.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS).toBe("1");
  expect(launch.env.MOZ_HEADLESS).toBe("1");
  expect(ext.extensionUrl("popup/index.html")).toBe(`moz-extension://${ext.extensionId}/popup/index.html`);
  await ext.close();
  expect(ff.log.closed).toBe(true);
});

test("Firefox: openPage sends the navigation over the BiDi connection, and a window shows when headless is false", async () => {
  const dir = await firefoxProject();
  const ff = fakeFirefoxPuppeteer();
  const ext = await launchPuppeteerExtension(ff.puppeteer, { browser: "firefox", rootDir: dir, binary: await fakeChrome("firefox"), headless: false, extkitCommand: CLI });
  expect(ff.log.launch!.headless).toBe(false);
  expect(ff.log.launch!.env.MOZ_HEADLESS).toBeUndefined();
  await ext.openPage("/options/index.html");
  expect(ff.log.sent).toEqual([{ method: "browsingContext.navigate", params: { context: "ctx-9", url: `moz-extension://${ext.extensionId}/options/index.html`, wait: "complete" } }]);
  await ext.close();
});

test("Firefox: an old Puppeteer is reported, the browser is closed, and a build without a gecko id is explained", async () => {
  const dir = await firefoxProject();
  const old = fakeFirefoxPuppeteer({ noInstall: true });
  await expect(launchPuppeteerExtension(old.puppeteer, { browser: "firefox", rootDir: dir, binary: await fakeChrome("firefox"), extkitCommand: CLI })).rejects.toThrow("browser.installExtension is missing");
  expect(old.log.closed).toBe(true);

  const noContext = fakeFirefoxPuppeteer({ noContext: true });
  const ext = await launchPuppeteerExtension(noContext.puppeteer, { browser: "firefox", rootDir: dir, binary: await fakeChrome("firefox"), extkitCommand: CLI });
  await expect(ext.openPage("popup/index.html")).rejects.toThrow("does not expose its WebDriver BiDi connection");
  await ext.close();

  await expect(launchPuppeteerExtension(fakeFirefoxPuppeteer().puppeteer, { browser: "firefox", rootDir: dir, binary: "/no/such/firefox" })).rejects.toThrow("not found");
});
