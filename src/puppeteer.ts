// Puppeteer helper: build the extension, find a browser that can load it, and launch it with the extension loaded, in Chrome or in
// Firefox. Puppeteer is passed in (the default export of `puppeteer` or `puppeteer-core`), so extkit does not depend on it.
//
// Like `extkitjs/playwright`, this file runs on Node and on Bun (it is its own entry point, `extkitjs/puppeteer`), so it
// uses no Bun API and builds by running the extkit CLI. Keep it that way: do not import build code here.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareChromeExtension } from "./util/chrome-launch";
import { prepareFirefoxExtension } from "./util/firefox-launch";

/** The part of a Puppeteer `Target` this helper uses. */
export interface PuppeteerTargetLike {
  type(): string;
  url(): string;
}

/** The part of a Puppeteer `Page` this helper uses. */
export interface PuppeteerPageLike {
  goto(url: string, options?: { timeout?: number }): Promise<unknown>;
  mainFrame(): { browsingContext?: { id: string } | undefined };
  close(): Promise<unknown>;
}

/** The part of a Puppeteer `Browser` this helper uses; the real one is returned to you unchanged. */
export interface PuppeteerBrowserLike<TPage extends PuppeteerPageLike = PuppeteerPageLike> {
  targets(): PuppeteerTargetLike[];
  waitForTarget(predicate: (target: PuppeteerTargetLike) => boolean | Promise<boolean>, options?: { timeout?: number }): Promise<PuppeteerTargetLike>;
  newPage(): Promise<TPage>;
  /** Firefox (WebDriver BiDi): installs an add-on from a folder. */
  installExtension?(path: string): Promise<unknown>;
  /** Firefox (WebDriver BiDi): the connection that commands are sent over. */
  connection?: { send(method: string, params: Record<string, unknown>): Promise<unknown> } | undefined;
  close(): Promise<unknown>;
}

/** What this helper passes to `puppeteer.launch` for Chrome. */
export interface PuppeteerLaunchOptions {
  executablePath: string;
  headless: boolean;
  userDataDir: string;
  args: string[];
  /** Puppeteer adds `--disable-extensions` by default, which stops every extension from loading. */
  ignoreDefaultArgs: string[];
}

/** What this helper passes to `puppeteer.launch` for Firefox. */
export interface PuppeteerFirefoxLaunchOptions {
  browser: "firefox";
  executablePath: string;
  headless: boolean;
  env: Record<string, string | undefined>;
  extraPrefsFirefox: Record<string, string | number | boolean>;
}

/** The part of Puppeteer itself this helper uses (`import puppeteer from "puppeteer"`). */
export interface PuppeteerLike<TBrowser extends PuppeteerBrowserLike> {
  launch(options: PuppeteerLaunchOptions | PuppeteerFirefoxLaunchOptions): Promise<TBrowser>;
}

export interface PuppeteerExtensionOptions {
  /** `"chrome"` (default) or `"firefox"`. */
  browser?: "chrome" | "firefox";
  /** Project folder. Default: `EXTKIT_ROOT_DIR` or the current folder. */
  rootDir?: string;
  /** The browser to use. Default: the usual extkit order (`EXTKIT_CHROMIUM_BINARY` / `EXTKIT_GECKO_BINARY`, config, `extkit install-browser`, system). */
  binary?: string;
  /** Run without a window. Default: true. */
  headless?: boolean;
  /** Extra browser arguments (Chrome). */
  args?: string[];
  /** How long to wait for the extension's service worker (Chrome). Default: 10000. */
  timeoutMs?: number;
  /**
   * A folder that is already built (for example `.output/chrome-mv3`): it is loaded as it is and the project is not built, so CI can build once and
   * share the folder between test shards. Relative to `rootDir`. It must hold `manifest.json`.
   */
  outDir?: string;
  /** The command that runs extkit, before its arguments. Default: this package's launcher, run by the current runtime. */
  extkitCommand?: string[];
}

export interface PuppeteerExtension<TBrowser, TPage = PuppeteerPageLike> {
  browser: TBrowser;
  /** Which browser was started. */
  browserName: "chrome" | "firefox";
  /** The id in the extension's page addresses: the Chrome extension id, or the Firefox `moz-extension://` id. */
  extensionId: string;
  /** Firefox: the add-on's own id (`browser_specific_settings.gecko.id`). */
  geckoId?: string | undefined;
  /** The address of a file of the extension, for example `extensionUrl("popup/index.html")`. */
  extensionUrl: (path: string) => string;
  /** Opens a new tab on a page of the extension and waits for it to load. Works in both browsers (Puppeteer's own `goto` cannot open an add-on page in Firefox). */
  openPage: (path: string) => Promise<TPage>;
  /** The folder that was built and loaded. */
  outDir: string;
  /** The browser that was started. */
  binary: string;
  /** Closes the browser and removes its throwaway profile. */
  close: () => Promise<void>;
}

const defaultExtkitCommand = () => [process.execPath, fileURLToPath(new URL("../bin/extkit.mjs", import.meta.url))];

/**
 * Builds the project and launches it in Puppeteer with the extension loaded, in Chrome (default) or Firefox.
 *
 * ```ts
 * import puppeteer from "puppeteer";
 * import { launchPuppeteerExtension } from "extkitjs/puppeteer";
 * const { browser, extensionId, openPage, close } = await launchPuppeteerExtension(puppeteer);                        // Chrome
 * const firefox = await launchPuppeteerExtension(puppeteer, { browser: "firefox" });                                  // Firefox
 * const popup = await openPage("popup/index.html");
 * ```
 *
 * Chrome needs a build that still accepts `--load-extension`: Chrome for Testing (`extkit install-browser chrome`) or
 * Chromium. Google Chrome 137 and later ignores the flag, so this stops with a message instead of starting a browser that
 * would never load the extension. Firefox installs the add-on over WebDriver BiDi (Puppeteer 24 or later).
 */
export async function launchPuppeteerExtension<TBrowser extends PuppeteerBrowserLike<TPage>, TPage extends PuppeteerPageLike = PuppeteerPageLike>(
  puppeteer: PuppeteerLike<TBrowser>,
  options: PuppeteerExtensionOptions = {},
): Promise<PuppeteerExtension<TBrowser, TPage>> {
  if (options.browser === "firefox") return launchFirefox<TBrowser, TPage>(puppeteer, options);
  const { binary, outDir } = await prepareChromeExtension(
    { rootDir: options.rootDir, binary: options.binary, outDir: options.outDir, extkitCommand: options.extkitCommand ?? defaultExtkitCommand() },
    "Puppeteer",
  );
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-puppeteer-"));
  let browser: TBrowser | undefined;
  try {
    browser = await puppeteer.launch({
      executablePath: binary,
      headless: options.headless ?? true,
      userDataDir: profileDir,
      args: [`--disable-extensions-except=${outDir}`, `--load-extension=${outDir}`, ...(options.args ?? [])],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    const isWorker = (t: PuppeteerTargetLike) => t.type() === "service_worker" && t.url().startsWith("chrome-extension://");
    const target = browser.targets().find(isWorker) ?? (await browser.waitForTarget(isWorker, { timeout: options.timeoutMs ?? 10_000 }));
    const extensionId = new URL(target.url()).host;
    const started = browser;
    const extensionUrl = (path: string) => `chrome-extension://${extensionId}/${path.replace(/^\/+/, "")}`;
    return {
      browser: started,
      browserName: "chrome",
      extensionId,
      extensionUrl,
      openPage: async (path) => {
        const page = await started.newPage();
        await page.goto(extensionUrl(path));
        return page;
      },
      outDir,
      binary,
      close: async () => {
        await started.close().catch(() => {});
        await rm(profileDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await browser?.close().catch(() => {});
    await rm(profileDir, { recursive: true, force: true });
    throw err;
  }
}

async function launchFirefox<TBrowser extends PuppeteerBrowserLike<TPage>, TPage extends PuppeteerPageLike>(
  puppeteer: PuppeteerLike<TBrowser>,
  options: PuppeteerExtensionOptions,
): Promise<PuppeteerExtension<TBrowser, TPage>> {
  const setup = await prepareFirefoxExtension({ rootDir: options.rootDir, binary: options.binary, headless: options.headless, outDir: options.outDir, extkitCommand: options.extkitCommand ?? defaultExtkitCommand() });
  let browser: TBrowser | undefined;
  try {
    browser = await puppeteer.launch({
      browser: "firefox",
      executablePath: setup.binary,
      headless: options.headless ?? true,
      env: { ...process.env, ...setup.env },
      extraPrefsFirefox: setup.prefs,
    });
    if (!browser.installExtension) {
      throw new Error("This Puppeteer cannot install a Firefox add-on (browser.installExtension is missing). Use puppeteer or puppeteer-core 24 or later.");
    }
    await browser.installExtension(setup.outDir);
    const started = browser;
    const extensionUrl = (path: string) => `moz-extension://${setup.uuid}/${path.replace(/^\/+/, "")}`;
    return {
      browser: started,
      browserName: "firefox",
      extensionId: setup.uuid,
      geckoId: setup.geckoId,
      extensionUrl,
      openPage: async (path) => {
        const page = await started.newPage();
        // Puppeteer's goto waits for events that an add-on page never sends, so the navigation is sent over the BiDi connection.
        const context = page.mainFrame().browsingContext?.id;
        if (!started.connection || !context) {
          throw new Error("This Puppeteer does not expose its WebDriver BiDi connection, which is needed to open a page of a Firefox add-on. Use puppeteer or puppeteer-core 24 or later.");
        }
        await started.connection.send("browsingContext.navigate", { context, url: extensionUrl(path), wait: "complete" });
        return page;
      },
      outDir: setup.outDir,
      binary: setup.binary,
      close: async () => {
        await started.close().catch(() => {});
      },
    };
  } catch (err) {
    await browser?.close().catch(() => {});
    throw err;
  }
}
