// Selenium helper: build the extension for Firefox, start Firefox through geckodriver, install the add-on and tell the test what
// address its pages have. Selenium is passed in (`import * as selenium from "selenium-webdriver"` and its `firefox` module), so
// extkit does not depend on it.
//
// Like `extkitjs/playwright`, this file runs on Node and on Bun (it is its own entry point, `extkitjs/selenium`), so it uses no Bun
// API and builds by running the extkit CLI. Keep it that way: do not import build code here.
//
// Only Firefox is covered. For Chrome, Selenium's own `chrome.Options().addArguments("--load-extension=<dir>")` does the job.
import { fileURLToPath } from "node:url";
import { prepareFirefoxExtension } from "./util/firefox-launch";

/** The part of Selenium's `firefox.Options` this helper uses. */
export interface SeleniumFirefoxOptionsLike {
  setBinary(path: string): unknown;
  addArguments(...args: string[]): unknown;
  setPreference(name: string, value: string | number | boolean): unknown;
}

/** The part of Selenium's `WebDriver` this helper uses; the real one is returned to you unchanged. */
export interface SeleniumDriverLike {
  installAddon(path: string, temporary?: boolean): Promise<string>;
  get(url: string): Promise<unknown>;
  quit(): Promise<unknown>;
}

/** The part of Selenium's `Builder` this helper uses. */
export interface SeleniumBuilderLike<TDriver extends SeleniumDriverLike> {
  forBrowser(name: string): SeleniumBuilderLike<TDriver>;
  setFirefoxOptions(options: unknown): SeleniumBuilderLike<TDriver>;
  setFirefoxService?(service: unknown): SeleniumBuilderLike<TDriver>;
  build(): Promise<TDriver>;
}

/** What this helper uses of the `selenium-webdriver` package. */
export interface SeleniumLike<TDriver extends SeleniumDriverLike> {
  Builder: new () => SeleniumBuilderLike<TDriver>;
  firefox: {
    Options: new () => SeleniumFirefoxOptionsLike;
    ServiceBuilder?: new (geckodriverPath?: string) => unknown;
  };
}

export interface SeleniumExtensionOptions {
  /** Project folder. Default: `EXTKIT_ROOT_DIR` or the current folder. */
  rootDir?: string;
  /** Firefox to use. Default: the usual extkit order (`EXTKIT_GECKO_BINARY`, config, `extkit install-browser firefox`, system). */
  binary?: string;
  /** Run without a window. Default: true. */
  headless?: boolean;
  /**
   * A folder that is already built (for example `.output/firefox-mv3`): it is installed as it is and the project is not built, so CI can build once
   * and share the folder between shards. Relative to `rootDir`. It must hold `manifest.json`.
   */
  outDir?: string | undefined;
  /**
   * Firefox preferences to set (for example `{ "intl.accept_languages": "de" }`). The ones the helper needs to open the add-on's pages
   * (its fixed address, the optional-permission prompt) are applied after these and win.
   */
  firefoxPrefs?: Record<string, string | number | boolean> | undefined;
  /** Path of geckodriver. Default: the one Selenium finds or fetches itself. */
  geckodriverPath?: string | undefined;
  /** The command that runs extkit, before its arguments. Default: this package's launcher, run by the current runtime. */
  extkitCommand?: string[];
}

export interface SeleniumExtension<TDriver> {
  driver: TDriver;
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
  /** Quits the browser. */
  close: () => Promise<void>;
}

/**
 * Builds the project for Firefox, starts Firefox with Selenium and installs the add-on.
 *
 * ```ts
 * import * as selenium from "selenium-webdriver";
 * import * as firefox from "selenium-webdriver/firefox";
 * import { launchSeleniumFirefoxExtension } from "extkitjs/selenium";
 * const { driver, openPage, close } = await launchSeleniumFirefoxExtension({ Builder: selenium.Builder, firefox });
 * await openPage("popup/index.html");
 * ```
 *
 * Firefox is started with system access (which lets a test open the add-on's own pages), with the add-on's address fixed so the
 * test knows it, and with its optional-permission prompt off.
 */
export async function launchSeleniumFirefoxExtension<TDriver extends SeleniumDriverLike>(
  selenium: SeleniumLike<TDriver>,
  options: SeleniumExtensionOptions = {},
): Promise<SeleniumExtension<TDriver>> {
  const setup = await prepareFirefoxExtension({
    rootDir: options.rootDir,
    binary: options.binary,
    headless: options.headless,
    outDir: options.outDir,
    extkitCommand: options.extkitCommand ?? [process.execPath, fileURLToPath(new URL("../bin/extkit.mjs", import.meta.url))],
  });
  const firefoxOptions = new selenium.firefox.Options();
  firefoxOptions.setBinary(setup.binary);
  if (options.headless !== false) firefoxOptions.addArguments("-headless");
  for (const [name, value] of Object.entries({ ...options.firefoxPrefs, ...setup.prefs })) firefoxOptions.setPreference(name, value);

  let builder = new selenium.Builder().forBrowser("firefox").setFirefoxOptions(firefoxOptions);
  if (options.geckodriverPath) {
    if (!selenium.firefox.ServiceBuilder || !builder.setFirefoxService) {
      throw new Error("This Selenium cannot be given a geckodriver path (firefox.ServiceBuilder or Builder.setFirefoxService is missing).");
    }
    builder = builder.setFirefoxService(new selenium.firefox.ServiceBuilder(options.geckodriverPath));
  }

  // geckodriver starts Firefox with the environment of this process, so the variables are set while the session is created.
  const saved: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(setup.env)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  let driver: TDriver | undefined;
  try {
    driver = await builder.build();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  try {
    await driver.installAddon(setup.outDir, true);
  } catch (err) {
    await driver.quit().catch(() => {});
    throw err;
  }
  const started = driver;
  const extensionUrl = (path: string) => `moz-extension://${setup.uuid}/${path.replace(/^\/+/, "")}`;
  return {
    driver: started,
    extensionId: setup.uuid,
    geckoId: setup.geckoId,
    extensionUrl,
    openPage: async (path) => void (await started.get(extensionUrl(path))),
    outDir: setup.outDir,
    binary: setup.binary,
    close: async () => {
      await started.quit().catch(() => {});
    },
  };
}
