// WebdriverIO helper: build the extension for Firefox, start Firefox through geckodriver, install the add-on over WebDriver BiDi and
// tell the test what address its pages have. WebdriverIO is passed in (`import { remote } from "webdriverio"`), so extkit does not
// depend on it.
//
// Like `extkitjs/playwright`, this file runs on Node and on Bun (it is its own entry point, `extkitjs/webdriverio`), so it uses no Bun
// API and builds by running the extkit CLI. Keep it that way: do not import build code here.
//
// Only Firefox is covered. For Chrome, give `goog:chromeOptions` `args: ["--load-extension=<dir>"]` with the folder from `extkit build`.
import { fileURLToPath } from "node:url";
import { prepareFirefoxExtension } from "./util/firefox-launch";

/** The part of a WebdriverIO browser this helper uses; the real one is returned to you unchanged. */
export interface WebdriverioBrowserLike {
  webExtensionInstall(options: { extensionData: { type: "path"; path: string } }): Promise<unknown>;
  url(url: string): Promise<unknown>;
  deleteSession(): Promise<unknown>;
}

/** What this helper uses of the `webdriverio` package. */
export interface WebdriverioLike<TBrowser extends WebdriverioBrowserLike> {
  remote(options: { logLevel?: string; capabilities: Record<string, unknown> }): Promise<TBrowser>;
}

export interface WebdriverioExtensionOptions {
  /** Project folder. Default: `EXTKIT_ROOT_DIR` or the current folder. */
  rootDir?: string | undefined;
  /** Firefox to use. Default: the usual extkit order (`EXTKIT_GECKO_BINARY`, config, `extkit install-browser firefox`, system). */
  binary?: string | undefined;
  /** Run without a window. Default: true. */
  headless?: boolean | undefined;
  /** A folder that is already built: it is installed as it is and the project is not built. Relative to `rootDir`; it must hold `manifest.json`. */
  outDir?: string | undefined;
  /** Firefox preferences to set. The ones the helper needs to open the add-on's pages are applied after these and win. */
  firefoxPrefs?: Record<string, string | number | boolean> | undefined;
  /** Path of geckodriver. Default: the one WebdriverIO finds or fetches itself. */
  geckodriverPath?: string | undefined;
  /** WebdriverIO's log level. Default: `"error"`. */
  logLevel?: string | undefined;
  /** The command that runs extkit, before its arguments. Default: this package's launcher, run by the current runtime. */
  extkitCommand?: string[] | undefined;
}

export interface WebdriverioExtension<TBrowser> {
  browser: TBrowser;
  /** The id in the add-on's `moz-extension://` addresses. */
  extensionId: string;
  /** The add-on's own id (`browser_specific_settings.gecko.id`). */
  geckoId: string;
  /** The address of a file of the add-on, for example `extensionUrl("popup/index.html")`. */
  extensionUrl: (path: string) => string;
  /** Opens a page of the add-on in the current tab. */
  openPage: (path: string) => Promise<void>;
  /** The folder that was built and installed. */
  outDir: string;
  /** The Firefox that was started. */
  binary: string;
  /** Ends the session and closes the browser. */
  close: () => Promise<void>;
}

/**
 * Builds the project for Firefox, starts Firefox with WebdriverIO and installs the add-on.
 *
 * ```ts
 * import { remote } from "webdriverio";
 * import { launchWebdriverioFirefoxExtension } from "extkitjs/webdriverio";
 * const { browser, openPage, close } = await launchWebdriverioFirefoxExtension({ remote });
 * await openPage("popup/index.html");
 * await (await browser.$("#save")).click();
 * ```
 *
 * Firefox is started with system access (which lets a test open the add-on's own pages), with the add-on's address fixed so the
 * test knows it, and with its optional-permission prompt off. The session has WebDriver BiDi on, which is how the add-on is installed.
 */
export async function launchWebdriverioFirefoxExtension<TBrowser extends WebdriverioBrowserLike>(
  wdio: WebdriverioLike<TBrowser>,
  options: WebdriverioExtensionOptions = {},
): Promise<WebdriverioExtension<TBrowser>> {
  const setup = await prepareFirefoxExtension({
    rootDir: options.rootDir,
    binary: options.binary,
    headless: options.headless,
    outDir: options.outDir,
    extkitCommand: options.extkitCommand ?? [process.execPath, fileURLToPath(new URL("../bin/extkit.mjs", import.meta.url))],
  });
  const capabilities: Record<string, unknown> = {
    browserName: "firefox",
    webSocketUrl: true,
    "moz:firefoxOptions": {
      binary: setup.binary,
      args: options.headless === false ? [] : ["-headless"],
      prefs: { ...options.firefoxPrefs, ...setup.prefs },
    },
    ...(options.geckodriverPath ? { "wdio:geckodriverOptions": { binary: options.geckodriverPath } } : {}),
  };

  // geckodriver starts Firefox with the environment of this process, so the variables are set while the session is created.
  const saved: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(setup.env)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  let browser: TBrowser | undefined;
  try {
    browser = await wdio.remote({ logLevel: options.logLevel ?? "error", capabilities });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  try {
    await browser.webExtensionInstall({ extensionData: { type: "path", path: setup.outDir } });
  } catch (err) {
    await browser.deleteSession().catch(() => {});
    throw err;
  }
  const started = browser;
  const extensionUrl = (path: string) => `moz-extension://${setup.uuid}/${path.replace(/^\/+/, "")}`;
  return {
    browser: started,
    extensionId: setup.uuid,
    geckoId: setup.geckoId,
    extensionUrl,
    openPage: async (path) => void (await started.url(extensionUrl(path))),
    outDir: setup.outDir,
    binary: setup.binary,
    close: async () => {
      await started.deleteSession().catch(() => {});
    },
  };
}
