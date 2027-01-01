import { constants as fsConstants, existsSync, readFileSync, readdirSync } from "node:fs";
import { cp, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { WebDriverBiDiClient } from "../browsers/bidi";
import { launchExtensionBrowser } from "../browsers/browser";
import { closeFirefoxSidebar, constrainFirefoxTab, selectFirefoxTab, stopFirefoxBackground } from "./firefox-system";
import { buildExtension } from "../build";
import type { BrowserTarget } from "../types";
import { deserializeBidiValue, deserializeCdpResult, type BidiRemoteValue } from "./bidi-values";
import { ChromeNetworkMocker } from "./chrome-network";
import { FirefoxBackgroundMocker } from "./firefox-background-network";
import { FirefoxNetworkMocker } from "./firefox-network";
import { buildResponse, matcher, RouteTable, type RouteHandle, type RouteHandler, type RoutePattern, type RouteRequest, type RouteResponse } from "./network-routes";
import { FileOverrides, listFiles } from "./file-overrides";
import { inBackground } from "./firefox-background";
import { BACKGROUND_READY_EXPRESSION, declaresBackgroundPage, startBidiSession, waitForBackground, waitForExtensionUuid } from "./firefox-ready";
import { createPageActions, FILE_INPUT_MARK, markFileInput, runPageAction, type PageActionOptions, type PageTarget, type TestPageActions } from "./page-actions";
import { bidiInputBackend, chromeInputBackend, createRealInput } from "./real-input";
import { createPermissionsHelpers, type TestExtensionPermissions } from "./permissions-helpers";
import { retryAttempts } from "./retry";
import { createStorageHelpers, type TestExtensionStorage } from "./storage-helpers";
import { killChromeServiceWorker } from "./sw-torture";
import { startVirtualDisplay, type VirtualDisplay } from "./virtual-display";
import { createClipboardHelpers, type TestExtensionClipboard } from "./clipboard-helpers";
import { grantHostPermissions } from "./host-permissions";
import { createNavigation, type TestPageNavigation } from "./page-navigation";
import type { SafariExtension } from "../safari";
import { createPageEvents, type TestPageEvents } from "./page-events";
import { createPageClock, fakeClockSource, type FakeClockOptions, type PageClock } from "./fake-clock";
import { PAGE_TRACE_SOURCE, TraceRecorder, writeTrace, type PagePull } from "./trace";

/** Firefox will not make a window narrower than this many pixels (about); a narrower viewport is made by fixing the size of the element that shows the page. */
const FIREFOX_MIN_WINDOW_WIDTH = 500;

/** The blank page `ext.storage` runs in, written next to the manifest while a test runs. */
const TEST_BRIDGE_PAGE = "extkit-test-bridge.html";

export type ExtensionPageShorthand =
  | "popup"
  | "options"
  | "sidepanel"
  | "newtab"
  | "devtools"
  | "sandbox";

const PAGE_SHORTHANDS = new Set<string>([
  "popup",
  "options",
  "sidepanel",
  "newtab",
  "devtools",
  "sandbox",
]);

export interface LaunchTestExtensionOptions {
  rootDir?: string;
  /**
   * Safari (`browser: "safari"`) only: how the driver and the automation window are started, and what to do when the extension has no access to a site yet. `attended`
   * says that a person is at the Mac and can allow it when asked (default: true when there is a terminal); otherwise a page that needs the access fails with the
   * instructions. `accessTimeoutMs` is how long to wait for that person (default 180000).
   */
  safari?:
    | {
        technologyPreview?: boolean | undefined;
        safaridriverPath?: string | undefined;
        attended?: boolean | undefined;
        accessTimeoutMs?: number | undefined;
        say?: ((text: string) => void) | undefined;
        extkitCommand?: string[] | undefined;
      }
    | undefined;
  /**
   * Chrome: grant the site permissions the extension asks for only when needed (`optional_host_permissions`, host patterns in `optional_permissions`) when it is installed,
   * instead of at a prompt the test cannot answer. It is done on a throwaway copy of the build: `<all_urls>` and the like move to `host_permissions`. The
   * permissions are then required ones, so `ext.permissions.revoke` cannot take them away again. Firefox ignores this: it grants a host permission only on request
   * (use `ext.permissions.grant`).
   */
  grantHostPermissions?: boolean | undefined;
  /**
   * Extra command-line flags for Chrome (and the other Chromium browsers): `--no-sandbox` on a CI runner that forbids the sandbox, `--host-resolver-rules=...`, a proxy.
   * They come after the flags the helper sets. Ignored by Firefox (use `firefoxPrefs`).
   */
  chromiumArgs?: string[] | undefined;
  browser?: BrowserTarget | undefined;
  manifestVersion?: 2 | 3 | undefined;
  /**
   * Test a folder that is already built instead of building the project: the build of another tool (a WXT build that ships), or one made earlier.
   * It is relative to `rootDir`, must hold `manifest.json`, and is copied to a throwaway folder first, so the test's helper page never lands in
   * (and the browser never changes) the folder you ship. `browser` says which browser the build is for.
   */
  outDir?: string | undefined;
  /** Run without a window (for CI and for runs nobody watches). Default: `EXTKIT_TEST_HEADLESS=1`, else a window. */
  headless?: boolean | undefined;
  /**
   * Start this browser on a display of its own (Linux, needs Xvfb): browsers on one display share the system clipboard and the focus, so tests that run in parallel can
   * read what another test copied. `true` gives a 1280x1024 screen; `{ size: "1920x1080" }` another. The display is stopped with the browser. Not for `headless` runs, which
   * have no display to share.
   */
  isolatedDisplay?: boolean | { size?: string } | undefined;
  /**
   * Firefox only: close the sidebar that Firefox opens when it installs an extension with a `sidebar_action`, so that page is not alive during the test (it can write
   * to storage the test is using). Default: `false` (the sidebar is left as Firefox opens it).
   */
  closeSidebar?: boolean | undefined;
  /** The size of the first window in pixels, for tests of layout. */
  windowSize?: { width: number; height: number } | undefined;
  /** The colour scheme pages see in `prefers-color-scheme` from the start, in both browsers. Change it later, for one page, with `page.setColorScheme`. Default: the system's. */
  colorScheme?: "light" | "dark" | undefined;
  /** What `prefers-reduced-motion` says from the start, in both browsers. Change it later, for one page, with `page.setReducedMotion` (Chrome). */
  reducedMotion?: "reduce" | "no-preference" | undefined;
  /**
   * Records what the pages log and request, so that `ext.saveTrace()` and `ext.withTrace()` can save it with a screenshot and the HTML of each open page.
   * `true` (or `EXTKIT_TRACE=1`) saves into `.extkit/traces`; `{ dir }` (or `EXTKIT_TRACE_DIR`) says where. Off by default. Only the pages `openPage` opened are recorded, not the
   * extension's background.
   */
  trace?: boolean | { dir?: string | undefined } | undefined;
}

export interface TestExtensionPage extends TestPageActions, TestPageNavigation, Omit<TestPageEvents, "stopEvents"> {
  url: string;
  evaluate: <T = unknown>(
    fnOrExpr: string | ((...args: never[]) => T),
    ...args: unknown[]
  ) => Promise<T>;
  /** Like `evaluate`, run as if the user had just clicked: what a browser only allows from a user action (`permissions.request`, opening a popup) works. */
  evaluateWithUserGesture: <T = unknown>(
    fnOrExpr: string | ((...args: never[]) => T),
    ...args: unknown[]
  ) => Promise<T>;
  waitForContentScript: (selectorOrMarker?: string, timeoutMs?: number) => Promise<boolean>;
  /**
   * Raw Chrome DevTools Protocol on this page, for what the helpers do not cover (throttling the network, geolocation, accessibility tree, touch emulation...).
   * Chrome only: Firefox has no such protocol and these calls say so. The connection stays open until the page closes, so a domain you enable
   * (`Network.enable`) and an emulation you set stay in force.
   *
   * ```ts
   * await page.cdp.send("Emulation.setGeolocationOverride", { latitude: 52.5, longitude: 13.4, accuracy: 10 });
   * await page.cdp.send("Network.enable");
   * const off = page.cdp.on("Network.requestWillBeSent", (p) => console.log(p.request.url));
   * ```
   */
  cdp: {
    send: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;
    /** Calls `listener` for each event of that name (`"Network.responseReceived"`). Gives a function that stops it. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shape of an event depends on its name
    on: (event: string, listener: (params: any) => void) => () => void;
  };
  /**
   * Brings this page's tab to the front. A browser treats the tab behind another one as hidden (`document.hidden`, no animation frames, throttled timers), so after a
   * second page was opened, call this before a test that depends on what a visible page does. Resolves once the page reports itself visible.
   */
  bringToFront: () => Promise<void>;
  /** The fake clock of this page, if `ext.installClock()` was called before it was opened. See `PageClock`. */
  clock: PageClock;
  /**
   * What `prefers-color-scheme` says on this page: `"dark"`, `"light"`, or `"system"` to go back to the system's. In Chrome this changes at any time;
   * Firefox sets it for the whole browser when it starts, so there it only works through the `colorScheme` launch option and this call says so.
   */
  setColorScheme: (scheme: "light" | "dark" | "system") => Promise<void>;
  /** What `prefers-reduced-motion` says on this page. Like the colour scheme: any time in Chrome; in Firefox only the value set with the `reducedMotion` launch option. */
  setReducedMotion: (value: "reduce" | "no-preference" | "system") => Promise<void>;
  /** What `forced-colors` says on this page (`"active"` is Windows high contrast). Chrome only; Firefox cannot be made to report it, and says so. */
  setForcedColors: (value: "active" | "none" | "system") => Promise<void>;
  /**
   * Chooses files in a file input, as the file dialog would: the page gets `input` and `change` events with the files. `target` is a CSS selector or
   * what a person sees (see `PageTarget`); the input may be hidden. Paths are relative to the folder the test runs in, or absolute. The files must exist.
   */
  setInputFiles: (target: PageTarget, files: string | string[], options?: PageActionOptions) => Promise<void>;
  /**
   * Makes the page's viewport (the area the page draws in, what `innerWidth` and `innerHeight` report) this size, for layout tests. In Chrome it
   * resizes the window the page is in, so other pages in that window change too; in Firefox only this page changes.
   */
  setViewportSize: (width: number, height: number) => Promise<void>;
  /**
   * A PNG of the page. `fullPage` takes the whole document instead of what is on screen. With `path`, the image is also written to that file.
   * Works the same in Chrome and Firefox, headless or not.
   */
  screenshot: (options?: { path?: string | undefined; fullPage?: boolean | undefined }) => Promise<Uint8Array>;
  close: () => Promise<void>;
}

/** Absolute paths for the files of an upload, and an error naming the first that is missing. */
function uploadPaths(files: string | string[]): string[] {
  const list = (Array.isArray(files) ? files : [files]).map((f) => resolve(f));
  const missing = list.find((f) => !existsSync(f));
  if (missing) throw new Error(`[extkit test] Cannot upload ${missing}: the file does not exist.`);
  return list;
}

/** Writes the image when the test asked for a file, and hands the bytes back. */
async function finishScreenshot(png: Uint8Array, path: string | undefined): Promise<Uint8Array> {
  if (path) await writeFile(path, png);
  return png;
}

export interface TestExtensionHandle {
  browser: BrowserTarget;
  outDir: string;
  /** Safari only: the helper under the handle (`webdriver`, `driverUrl`, `page` of the first window). */
  safari?: SafariExtension | undefined;
  extensionId?: string | undefined;
  debugPort?: number;
  browserPid?: number | undefined;
  openPage: (urlOrPage: string | ExtensionPageShorthand) => Promise<TestExtensionPage>;
  /**
   * Runs `action` (a click that makes the extension open a tab or a window, `tabs.create`, `window.open`) and resolves with the page it opened, once it has loaded.
   * `url` picks the one you want when the action opens several. The page has all the actions, `expect`, `evaluate` and `clock` of one from `openPage`; a trace does not
   * cover it.
   *
   * ```ts
   * const welcome = await ext.waitForPage(() => options.click({ text: "Open the guide" }));
   * await welcome.expect("h1").toHaveText("Welcome");
   * ```
   */
  waitForPage: (action: () => Promise<unknown>, options?: { url?: string | RegExp; timeoutMs?: number }) => Promise<TestExtensionPage>;
  /** The tabs that are open now (the helper page of the test left out), by address. */
  pages: () => Promise<Array<{ url: string }>>;
  waitForContentScript: (
    page: TestExtensionPage,
    selectorOrMarker?: string,
    timeoutMs?: number,
  ) => Promise<boolean>;
  serviceWorker: {
    evaluate: <T = unknown>(
      fnOrExpr: string | ((...args: never[]) => T),
      ...args: unknown[]
    ) => Promise<T>;
  };
  /**
   * Saves a trace of the test so far in a new folder under the trace folder and gives its path: `report.md` (read this first), `console.json`, `network.json`, and for each
   * open page a screenshot (`page-1.png`) and its HTML. The console and network files are empty unless `trace` was set when the test started; the screenshots and HTML are always saved.
   */
  saveTrace: (name?: string) => Promise<string>;
  /**
   * Runs `fn`, and if it throws saves a trace named `name` before the error goes on (its message gets a line with the folder). Use it around a test body, so a failure that
   * only happens on a CI machine leaves something to read: `await ext.withTrace("popup saves", async () => { ... })`.
   */
  withTrace: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  /**
   * Runs a script in every page opened from now on, before any script of the page's own: to fake `Date`, set a flag, stub `fetch`, or read what the page does while it
   * loads. A function is run with `args` (JSON-able); a string is run as it is. Pages that are already open are not changed. Chrome and Firefox, extension pages and
   * others; it does not reach content scripts or the extension's background.
   *
   * ```ts
   * await ext.addInitScript((id: string) => { (window as any).__testId = id; }, "run-7");
   * const page = await ext.openPage("popup"); // sees window.__testId from its first line
   * ```
   */
  addInitScript: (script: string | ((...args: never[]) => void), ...args: unknown[]) => Promise<void>;
  /**
   * Puts a fake clock in every page opened from now on: `Date`, `setTimeout`, `setInterval`, `requestAnimationFrame` and `performance.now` follow a time the test controls, so a wait of a
   * minute takes no time. `now` (a number or a Date) is where time starts; time then moves at the real speed unless `run: false`, and `page.clock.tick(ms)` jumps ahead and runs
   * the timers that fall due, in order. It is an init script, so `clearInitScripts` removes it for pages opened later. It covers the pages, not the extension's background.
   *
   * ```ts
   * await ext.installClock({ now: Date.UTC(2026, 0, 1), run: false });
   * const page = await ext.openPage("popup");
   * await page.clock.tick(60_000); // a minute passes; the popup's timers run
   * ```
   */
  installClock: (options?: Omit<FakeClockOptions, "now"> & { now?: number | Date | undefined }) => Promise<void>;
  /** Stops `addInitScript` scripts from running in pages opened after this. */
  clearInitScripts: () => Promise<void>;
  /** The folder the browser saves downloads in during this test. It is removed when the test closes. */
  downloadDir: string;
  /**
   * Runs `action` (a click that starts a download) and waits for the file it saves, then gives its name, path and size. Chrome and Firefox both save
   * into `downloadDir` without asking. Start the download with a real click (`click(target, { real: true })`): a browser ignores a download that no user action
   * started, and the page's own `el.click()` is not one. Rejects if nothing finishes downloading in `timeoutMs` (default 15000).
   *
   * ```ts
   * const file = await ext.waitForDownload(() => page.click({ text: "Export" }, { real: true }));
   * expect(await Bun.file(file.path).text()).toContain("id,name");
   * ```
   */
  waitForDownload: (action: () => Promise<unknown>, options?: { timeoutMs?: number }) => Promise<{ name: string; path: string; size: number }>;
  /**
   * Stops the extension's background, as the browser does when it has been idle, and resolves once it has stopped. The next message to the extension, or the next
   * `serviceWorker.evaluate`, starts it again, so a test can check that what the extension saved is still there. Chrome stops the MV3 service worker; Firefox stops the
   * background page (an event page: `background.scripts` with `persistent: false`, or MV3).
   *
   * ```ts
   * await ext.stopBackground();
   * expect(await ext.serviceWorker.evaluate("typeof inMemoryCounter")).toBe("undefined"); // started again, so its variables are new
   * ```
   */
  stopBackground: () => Promise<void>;
  /** Terminates the running MV3 service worker (Chromium only) to test sleep/wake recovery. In Firefox use `stopBackground`. */
  killServiceWorker?: () => Promise<{ killed: boolean; targetId?: string }>;
  /**
   * Answers the http and https requests that pages make (and, in Chrome, the extension's service worker) with something the test
   * chooses, so a test needs no server. Resolves once requests are being intercepted. The newest route that matches answers; a handler
   * that returns nothing passes the request on to the next route, and after the last one to the network. See `RouteResult`.
   *
   * ```ts
   * await ext.route("https://api.example.com/user", { json: { name: "Ada" } });
   * await ext.route({ url: "https://api.example.com/*", method: "POST" }, (request) => ({ status: 201, json: { echo: request.postData } }));
   * await ext.route(/\/ads\//, "abort");
   * ```
   *
   * In Firefox the background page's `fetch` calls are answered too (its `fetch` is replaced while a route is set); other requests it makes are not.
   */
  route: (pattern: RoutePattern, handler: RouteHandler) => Promise<RouteHandle>;
  /** Removes every route. Requests go to the network again. */
  unrouteAll: () => Promise<void>;
  /** Set up and read the extension's storage (`local`, `sync` or `session`), the same in Chrome and Firefox. Needs the `storage` permission. */
  storage: TestExtensionStorage;
  /** Read, grant and revoke the extension's optional permissions, in Chrome and Firefox. */
  permissions: TestExtensionPermissions;
  /** Read and write the system clipboard. Firefox refuses the page's own `navigator.clipboard.readText()`; this pastes the way a person does. Needs `clipboardRead` / `clipboardWrite`. */
  clipboard: TestExtensionClipboard;
  close: () => Promise<void>;
}

export function resolveExtensionPageUrl(
  urlOrPage: string | ExtensionPageShorthand,
  browser: BrowserTarget,
  extensionId?: string | undefined,
  profileDir?: string,
  outDir?: string,
  /** Firefox: the ID in the add-on's address, from launchExtensionBrowser. */
  extensionUuid?: string,
): string {
  // An address (`https://...`, `chrome-extension://...`, `about:blank`) is opened as it is.
  if (!PAGE_SHORTHANDS.has(urlOrPage) && /^[a-z][a-z0-9+.-]*:/i.test(urlOrPage)) return urlOrPage;
  let pagePath = `${urlOrPage}.html`;
  if (!PAGE_SHORTHANDS.has(urlOrPage)) {
    // A path inside the extension (`popup/index.html`, `/options.html`): it must be in the build, or the browser shows a blank page and says nothing.
    pagePath = urlOrPage.replace(/^\/+/, "");
    // A query or a fragment (`options.html#/settings`, `popup.html?tab=2`) is part of the address, not of the file's name.
    if (outDir && !existsSync(join(outDir, pagePath.replace(/[?#].*$/s, "")))) {
      throw new Error(
        `[extkit test] "${urlOrPage}" is not in the build (${outDir}). ` +
          `Use a shorthand (popup, options, sidepanel, newtab, devtools, sandbox), a full address, or one of the pages: ${listHtmlPages(outDir).join(", ") || "(none)"}.`,
      );
    }
  }
  if (outDir) {
    const manifestPath = join(outDir, "manifest.json");
    if (existsSync(manifestPath)) {
      try {
        const mf = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          action?: { default_popup?: string };
          browser_action?: { default_popup?: string };
          options_ui?: { page?: string };
          options_page?: string;
          side_panel?: { default_path?: string };
          sidebar_action?: { default_panel?: string };
          chrome_url_overrides?: { newtab?: string };
          devtools_page?: string;
        };
        const mapped =
          urlOrPage === "popup"
            ? mf.action?.default_popup ?? mf.browser_action?.default_popup
            : urlOrPage === "options"
              ? mf.options_ui?.page ?? mf.options_page
              : urlOrPage === "sidepanel"
                ? mf.side_panel?.default_path ?? mf.sidebar_action?.default_panel
                : urlOrPage === "newtab"
                  ? mf.chrome_url_overrides?.newtab
                  : urlOrPage === "devtools"
                    ? mf.devtools_page
                    : undefined;
        if (typeof mapped === "string" && mapped.trim()) {
          pagePath = mapped.replace(/^\/+/, "");
        }
      } catch { /* ignore */ }
    }
  }
  if (browser === "firefox") {
    if (extensionUuid) return `moz-extension://${extensionUuid}/${pagePath}`;
    if (profileDir && extensionId) {
      const prefsPath = join(profileDir, "prefs.js");
      if (existsSync(prefsPath)) {
        const prefsText = readFileSync(prefsPath, "utf8");
        const match = prefsText.match(
          /user_pref\("extensions\.webextensions\.uuids",\s*"((?:[^"\\]|\\.)*)"\)/,
        );
        if (match?.[1]) {
          try {
            const uuids = JSON.parse(match[1].replaceAll('\\"', '"')) as Record<string, string>;
            const uuid = uuids[extensionId];
            if (uuid) return `moz-extension://${uuid}/${pagePath}`;
          } catch { /* ignore */ }
        }
      }
    }
    throw new Error(
      `[extkit test] Could not resolve Firefox internal UUID for "${urlOrPage}" (extensionId=${extensionId ?? "unknown"}).`,
    );
  }
  if (!extensionId) {
    throw new Error(
      `[extkit test] Cannot open "${urlOrPage}" shorthand without an extensionId from CDP Extensions.loadUnpacked.`,
    );
  }
  return `chrome-extension://${extensionId}/${pagePath}`;
}

/** The HTML pages of a build (paths relative to it), for an error that says what could have been meant. */
function listHtmlPages(dir: string, base = dir, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "chunks") listHtmlPages(full, base, found);
    } else if (entry.name.endsWith(".html") && entry.name !== TEST_BRIDGE_PAGE) {
      found.push(full.slice(base.length + 1).replaceAll("\\", "/"));
    }
  }
  return found.sort();
}

/**
 * Firefox runs no script before an extension page's own through the browser's protocol, so a script that has to is a file of the build that every HTML page
 * loads first. `add` writes the file (again, to change it) and puts the tag in the pages once; `restore` puts the pages back as they were. The build is made again
 * at every test, so nothing of this outlasts the test.
 */
function createHtmlInjector(outDir: string) {
  const originals = new Map<string, string>();
  const tagged = new Set<string>();
  const written = new Set<string>();
  return {
    async add(name: string, content: string): Promise<void> {
      await Bun.write(join(outDir, name), content);
      written.add(name);
      if (tagged.has(name)) return;
      tagged.add(name);
      for (const rel of listHtmlPages(outDir)) {
        const file = join(outDir, rel);
        const html = await Bun.file(file).text();
        if (!originals.has(file)) originals.set(file, html);
        const tag = `<script src="/${name}"></script>`;
        await Bun.write(file, /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + tag) : tag + html);
      }
    },
    async restore(): Promise<void> {
      for (const [file, html] of originals) await Bun.write(file, html).catch(() => {});
      for (const name of written) await rm(join(outDir, name), { force: true });
    },
  };
}

/** What a failed page action says: the error's own message, without the type name and the stack of the page's code. */
function pageActionMessage(text: string | undefined): string {
  return String(text ?? "page action failed").split("\n")[0]!.replace(/^(Uncaught )?(Error|TypeError): /, "");
}

/** The source of a function that runs the page actions with the shadow roots it is handed (see `PageTarget.pierce`). */
/** Expressions that turn `saveAs` off for `downloads.download` in the realm they run in, and back on (a dialog nobody can answer would block the download). */
const DOWNLOADS_API = `(typeof browser !== "undefined" ? browser : chrome).downloads`;
const SAVE_AS_PATCH = `(() => {
  const downloads = ${DOWNLOADS_API};
  if (!downloads || downloads.__extkitDownload) return;
  const original = downloads.download;
  downloads.__extkitDownload = original;
  downloads.__extkitNames = [];
  downloads.download = function (options, ...rest) {
    if (options && options.filename) downloads.__extkitNames.push(options.filename);
    return original.call(this, options && options.saveAs ? { ...options, saveAs: false } : options, ...rest);
  };
})()`;
/** The `filename` options `downloads.download` was called with since the patch (and forgets them): Chrome's download switch names a file after its address, so the file is renamed to what was asked. */
const SAVE_AS_NAMES = `(() => {
  const downloads = ${DOWNLOADS_API};
  const names = (downloads && downloads.__extkitNames) || [];
  if (downloads) downloads.__extkitNames = [];
  return names;
})()`;
const SAVE_AS_RESTORE = `(() => {
  const downloads = ${DOWNLOADS_API};
  if (downloads && downloads.__extkitDownload) {
    downloads.download = downloads.__extkitDownload;
    delete downloads.__extkitDownload;
  }
})()`;
const SAVE_AS_OFF = `(function () {
  try {
    var api = typeof browser !== "undefined" ? browser : chrome;
    var downloads = api && api.downloads;
    if (!downloads || !downloads.download || downloads.__extkitSaveAs) return;
    var original = downloads.download;
    downloads.__extkitSaveAs = true;
    downloads.download = function (options) {
      var rest = Array.prototype.slice.call(arguments, 1);
      return original.apply(this, [options && options.saveAs ? Object.assign({}, options, { saveAs: false }) : options].concat(rest));
    };
  } catch (e) {}
})();
`;
const PIERCE_FUNCTION = `async function (op, targetJson, argJson, timeoutMs, ...roots) { return (${runPageAction.toString()})(op, targetJson, argJson, timeoutMs, roots); }`;

interface CdpDomNode {
  backendNodeId: number;
  shadowRootType?: string;
  shadowRoots?: CdpDomNode[];
  children?: CdpDomNode[];
}

/** Chrome: the shadow roots of a page, closed ones too, as handles the page's code can be given. Only the page's own frame. */
async function chromePierceRun(client: WebDriverBiDiClient, op: string, targetJson: string, argJson: string): Promise<string> {
  const { root } = await client.send<{ root: CdpDomNode }>("DOM.getDocument", { depth: -1, pierce: true }, 30_000);
  const ids: number[] = [];
  const walk = (node: CdpDomNode) => {
    for (const shadow of node.shadowRoots ?? []) {
      if (shadow.shadowRootType !== "user-agent") ids.push(shadow.backendNodeId);
      walk(shadow);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  const handle = async (backendNodeId: number) => (await client.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId }, 30_000)).object.objectId;
  const anchor = await handle(root.backendNodeId);
  const rootHandles: string[] = [];
  for (const id of ids) rootHandles.push(await handle(id).catch(() => ""));
  const res = await client.send<{ result?: { value?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
    "Runtime.callFunctionOn",
    {
      objectId: anchor,
      functionDeclaration: PIERCE_FUNCTION,
      arguments: [{ value: op }, { value: targetJson }, { value: argJson }, { value: 0 }, ...rootHandles.filter(Boolean).map((objectId) => ({ objectId }))],
      awaitPromise: true,
      returnByValue: true,
    },
    30_000,
  );
  if (res.exceptionDetails) throw new Error(pageActionMessage(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
  return String(res.result?.value ?? "null");
}

/** Firefox: the shadow roots of a page (closed ones too, through `includeShadowTree`) handed to the page actions as node references. */
async function firefoxPierceRun(bidi: WebDriverBiDiClient, context: string, op: string, targetJson: string, argJson: string): Promise<string> {
  const tree = await bidi.send<{ result?: unknown }>("script.callFunction", {
    functionDeclaration: "() => document.documentElement",
    target: { context },
    awaitPromise: false,
    resultOwnership: "root",
    serializationOptions: { maxDomDepth: null, includeShadowTree: "all" },
  });
  const sharedIds: string[] = [];
  const walk = (value: unknown, insideRoot = false) => {
    if (!value || typeof value !== "object") return;
    const node = value as { type?: string; sharedId?: string; value?: { shadowRoot?: unknown; children?: unknown[] } };
    if (insideRoot && node.sharedId) sharedIds.push(node.sharedId);
    if (node.type !== "node") return;
    if (node.value?.shadowRoot) walk(node.value.shadowRoot, true);
    for (const child of node.value?.children ?? []) walk(child);
  };
  walk(tree.result);
  const res = await bidi.send<{ result?: BidiRemoteValue; exceptionDetails?: { text?: string } }>("script.callFunction", {
    functionDeclaration: PIERCE_FUNCTION,
    arguments: [{ type: "string", value: op }, { type: "string", value: targetJson }, { type: "string", value: argJson }, { type: "number", value: 0 }, ...sharedIds.map((sharedId) => ({ type: "node", sharedId }))],
    target: { context },
    awaitPromise: true,
    resultOwnership: "none",
  });
  if (res.exceptionDetails) throw new Error(pageActionMessage(res.exceptionDetails.text));
  return String(deserializeBidiValue(res.result) ?? "null");
}

function serializeEvalExpression(
  fnOrExpr: string | ((...args: never[]) => unknown),
  args: unknown[],
): string {
  if (typeof fnOrExpr === "function") {
    return `(${fnOrExpr.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`;
  }
  return fnOrExpr;
}

/** Waits until the page says it is visible (a tab that was brought to the front takes a moment to). */
async function untilVisible(evaluate: (fn: string) => Promise<unknown>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while ((await evaluate("document.visibilityState")) !== "visible") {
    if (Date.now() >= deadline) throw new Error("[extkit test] bringToFront: the page still says it is hidden (document.visibilityState) after " + timeoutMs + " ms.");
    await Bun.sleep(50);
  }
}

/** The evaluated code threw: the target answered, so retrying elsewhere would not help (unlike a timeout). */
class EvaluatedCodeError extends Error {}

async function cdpEvaluate<T>(
  wsUrl: string,
  fnOrExpr: string | ((...args: never[]) => T),
  args: unknown[],
  timeoutMs = 5000,
  userGesture = false,
  retryConnect = true,
): Promise<T> {
  // A tab that was just opened, or a browser that just started, can refuse the first connection to its debugging socket. A
  // worker target is the exception: an old one never answers, and the caller moves on to the next target instead of waiting.
  const connect = () => WebDriverBiDiClient.connect(wsUrl, retryConnect ? 3000 : timeoutMs);
  const client = await (retryConnect ? retryAttempts(connect) : connect());
  try {
    const res = await client.send<{
      result?: { value?: T; unserializableValue?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string | undefined } };
    }>("Runtime.evaluate", {
      expression: serializeEvalExpression(fnOrExpr, args),
      awaitPromise: true,
      returnByValue: true,
      ...(userGesture ? { userGesture: true } : {}),
    }, timeoutMs);
    if (res.exceptionDetails) {
      throw new EvaluatedCodeError(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          "CDP Runtime.evaluate failed",
      );
    }
    return deserializeCdpResult(res.result) as T;
  } finally {
    client.close();
  }
}

async function fetchCdpTargets(debugPort: number) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  if (!res.ok) return [];
  return (await res.json()) as Array<{
    id: string;
    type: string;
    url: string;
    webSocketDebuggerUrl?: string;
  }>;
}

/**
 * Builds an extension, launches a real browser with CDP/BiDi enabled, and returns
 * page + service-worker evaluation helpers for E2E tests (`extkit test --browser`).
 */
export async function launchTestExtension(
  options: LaunchTestExtensionOptions = {},
): Promise<TestExtensionHandle> {
  // What was made on the way (the copy of a build, the profile, the download folder, the browser) is cleaned up if the launch fails part-way.
  const onFail: Array<() => unknown> = [];
  try {
    return await launchTestExtensionInner(options, onFail);
  } catch (err) {
    for (const undo of onFail.reverse()) await Promise.resolve(undo()).catch(() => {});
    throw err;
  }
}

async function launchTestExtensionInner(
  options: LaunchTestExtensionOptions,
  onFail: Array<() => unknown>,
): Promise<TestExtensionHandle> {
  const rootDir = options.rootDir ?? process.env.EXTKIT_ROOT_DIR ?? process.cwd();
  const envBrowser = process.env.EXTKIT_TEST_BROWSER as BrowserTarget | undefined;
  const targetBrowser = options.browser ?? envBrowser ?? "chrome";
  if (targetBrowser === "safari") {
    const { launchSafariTestExtension } = await import("./safari-runner");
    return launchSafariTestExtension(options, rootDir);
  }
  if (targetBrowser === "ladybird") throw new Error(`[extkit test] Ladybird can be started with "extkit dev --open -b ladybird", but extkit cannot drive it yet, so this command does not support it.`);

  // A prebuilt folder is copied, so the helper page and the browser's changes stay out of the folder that ships.
  let copiedBuild: string | undefined;
  let build: { outDir: string; browser: BrowserTarget };
  if (options.outDir !== undefined) {
    const source = resolve(rootDir, options.outDir);
    if (!existsSync(join(source, "manifest.json"))) {
      throw new Error(`[extkit test] outDir ${source} has no manifest.json, so it is not a built extension. Build it first, or leave outDir out and the project is built for you.`);
    }
    copiedBuild = await mkdtemp(join(tmpdir(), "extkit-test-build-"));
    const made = copiedBuild;
    onFail.push(() => rm(made, { recursive: true, force: true }));
    // Where the file system can clone files (APFS, btrfs) a copy is nearly free, and elsewhere it is a plain copy.
    await cp(source, copiedBuild, { recursive: true, mode: fsConstants.COPYFILE_FICLONE });
    build = { outDir: copiedBuild, browser: targetBrowser };
  } else {
    const built = await buildExtension(rootDir, { browser: targetBrowser, manifestVersion: options.manifestVersion });
    build = { outDir: built.outDir, browser: built.browser };
  }

  if (options.grantHostPermissions && build.browser !== "firefox") {
    // The manifest of a build the project keeps is not touched: the change is made on a copy.
    if (!copiedBuild) {
      copiedBuild = await mkdtemp(join(tmpdir(), "extkit-test-build-"));
      const made = copiedBuild;
      onFail.push(() => rm(made, { recursive: true, force: true }));
      await cp(build.outDir, copiedBuild, { recursive: true, mode: fsConstants.COPYFILE_FICLONE });
      build = { outDir: copiedBuild, browser: build.browser };
    }
    const manifestPath = join(build.outDir, "manifest.json");
    const manifest = JSON.parse(await Bun.file(manifestPath).text()) as Record<string, unknown>;
    await Bun.write(manifestPath, JSON.stringify(grantHostPermissions(manifest).manifest, null, 2));
  }

  // A blank extension page the storage helpers run in: it has the extension's APIs in every browser, and, unlike the
  // background, it is always there (Chrome stops an idle service worker; Firefox does not expose its background to tests).
  // Chrome refuses files whose names start with an underscore. It is removed again when the test closes.
  // Firefox reports nothing of an extension page's console or requests, so for a trace the pages of the build collect them themselves.
  const wantTrace = options.trace !== undefined && options.trace !== false ? true : process.env.EXTKIT_TRACE === "1";
  const injector = build.browser === "firefox" ? createHtmlInjector(build.outDir) : undefined;
  if (wantTrace && injector) await injector.add("extkit-trace.js", `(${PAGE_TRACE_SOURCE})();\n`);
  // Firefox shows a native Save As dialog for `downloads.download({ saveAs: true })` that nothing can answer, so the extension's pages call it without `saveAs`.
  if (injector) await injector.add("extkit-saveas.js", SAVE_AS_OFF);
  if (injector) onFail.push(() => injector.restore());
  const bridgePath = join(build.outDir, TEST_BRIDGE_PAGE);
  await Bun.write(bridgePath, "<!doctype html><meta charset=utf-8><title>extkit test bridge</title>\n");
  onFail.push(() => rm(bridgePath, { force: true }));

  // Every test starts from a profile of its own. The profile that `extkit dev` keeps in the project is reused between runs, and the
  // browser then loads the extension a second time a moment after it started, which closes any page a test has opened by then.
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-test-profile-"));
  const downloadDir = await mkdtemp(join(tmpdir(), "extkit-test-downloads-"));
  const dropProfile = async () => {
    await rm(downloadDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
    await rm(profileDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
  };
  // Firefox asks the user before it grants an optional permission; a test cannot answer, so the question is switched off.
  onFail.push(dropProfile);

  let virtualDisplay: VirtualDisplay | undefined;
  if (options.isolatedDisplay) {
    virtualDisplay = await startVirtualDisplay(options.isolatedDisplay === true ? {} : options.isolatedDisplay);
    onFail.push(() => virtualDisplay?.stop());
  }
  const launched = await launchExtensionBrowser(
    rootDir,
    build.outDir,
    build.browser,
    undefined,
    {
      profileDir,
      headless: options.headless ?? process.env.EXTKIT_TEST_HEADLESS === "1",
      ...(virtualDisplay ? { display: virtualDisplay.display } : {}),
      ...(options.windowSize ? { windowSize: options.windowSize } : {}),
      captureOutput: true,
      ...(build.browser !== "firefox" && options.chromiumArgs?.length ? { webExt: { chromiumArgs: options.chromiumArgs } } : {}),
      ...(build.browser === "firefox"
        ? {
            webExt: {
              firefoxPrefs: {
                "extensions.webextOptionalPermissionPrompts": false,
                // Downloads go to a folder of the test without a question.
                "browser.download.folderList": 2,
                "browser.download.dir": downloadDir,
                "browser.download.useDownloadDir": true,
                "browser.download.always_ask_before_handling_new_types": false,
                "browser.download.alwaysOpenPanel": false,
                "browser.download.manager.showWhenStarting": false,
                "browser.helperApps.neverAsk.saveToDisk": "text/csv,text/plain,application/json,application/octet-stream,application/pdf,application/zip,image/png,image/jpeg",
                // 0 is dark and 1 is light for the page's `prefers-color-scheme`; 2 follows the system.
                ...(options.reducedMotion ? { "ui.prefersReducedMotion": options.reducedMotion === "reduce" ? 1 : 0 } : {}),
                ...(options.colorScheme ? { "layout.css.prefers-color-scheme.content-override": options.colorScheme === "dark" ? 0 : 1 } : {}),
              },
            },
          }
        : {}),
    },
  );
  if (!launched || !launched.debugPort) {
    launched?.kill();
    await dropProfile();
    await rm(bridgePath, { force: true });
    if (copiedBuild) await rm(copiedBuild, { recursive: true, force: true });
    const said = launched?.output?.().trim();
    throw new Error(
      `[extkit test] Could not launch ${build.browser} with remote debugging (executable missing or unsupported target).${said ? ` The browser said:\n${said}` : ""}${build.browser !== "firefox" ? " On a CI runner that forbids the sandbox (Ubuntu 24.04 blocks user namespaces) pass chromiumArgs: [\"--no-sandbox\"], or lift the block." : ""}`,
    );
  }
  onFail.push(() => launched.kill());

  const debugPort = launched.debugPort;
  const openCleanups: Array<() => Promise<void> | void> = [() => rm(bridgePath, { force: true })];
  openCleanups.push(() => rm(downloadDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
  if (injector) openCleanups.push(() => injector.restore());
  // Firefox shows a native Save As dialog for `downloads.download({ saveAs: true })`, which nothing can answer; the Firefox branch sets this to turn that option off.
  let downloadHooks: { before: () => Promise<void>; after: () => Promise<void>; names?: () => Promise<string[]> } | undefined;
  const waitForDownload: TestExtensionHandle["waitForDownload"] = async (action, downloadOptions) => {
    const timeoutMs = downloadOptions?.timeoutMs ?? 15_000;
    await downloadHooks?.before().catch(() => {});
    try {
      const file = await waitForDownloadInner(action, timeoutMs);
      // A file that Chrome named after its address (or a uuid, for a blob) gets the name the extension asked for.
      const asked = (await downloadHooks?.names?.().catch(() => [] as string[])) ?? [];
      const wanted = asked.length === 1 ? basename(asked[0]!.replaceAll("\\", "/")) : "";
      if (wanted && wanted !== file.name && !wanted.startsWith(".") && !existsSync(join(downloadDir, wanted))) {
        await rename(file.path, join(downloadDir, wanted));
        return { name: wanted, path: join(downloadDir, wanted), size: file.size };
      }
      return file;
    } finally {
      await downloadHooks?.after().catch(() => {});
    }
  };
  const waitForDownloadInner = async (action: () => Promise<unknown>, timeoutMs: number): Promise<{ name: string; path: string; size: number }> => {
    const partial = /\.(?:crdownload|part|partial|tmp)$/i;
    // A file counts as new when its name is new, or when a file of that name was written again (its size or time changed).
    const signature = async (name: string) => {
      const s = await stat(join(downloadDir, name)).catch(() => undefined);
      return s ? `${s.size}:${s.mtimeMs}` : "";
    };
    const before = new Map<string, string>();
    for (const name of await readdir(downloadDir)) before.set(name, await signature(name));
    const isFresh = async (name: string) => !before.has(name) || before.get(name) !== (await signature(name));
    await action();
    const deadline = Date.now() + timeoutMs;
    let lastSeen: { name: string; size: number } | undefined;
    while (Date.now() < deadline) {
      let name: string | undefined;
      for (const n of await readdir(downloadDir)) {
        if (!partial.test(n) && !n.startsWith(".") && (await isFresh(n))) {
          name = n;
          break;
        }
      }
      if (name) {
        const size = (await stat(join(downloadDir, name))).size;
        // Done when no partial file is left and the size has stopped changing between two looks.
        const settled = !(await readdir(downloadDir)).some((n) => partial.test(n));
        if (settled && lastSeen?.name === name && lastSeen.size === size) return { name, path: join(downloadDir, name), size };
        lastSeen = { name, size };
      }
      await Bun.sleep(100);
    }
    const left: string[] = [];
    for (const n of await readdir(downloadDir)) if (await isFresh(n)) left.push(n);
    throw new Error(`[extkit test] No download finished within ${timeoutMs} ms (looked in ${downloadDir}${left.length ? `; unfinished: ${left.join(", ")}` : "; nothing was saved: start the download with click(target, { real: true }), as a browser ignores one that no user action started"}).`);
  };
  if (copiedBuild) openCleanups.push(() => rm(copiedBuild, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));

  // --- failure traces ---------------------------------------------------------------------------------------------------
  const traceOn = Boolean(options.trace) || process.env.EXTKIT_TRACE === "1";
  const traceDir = (typeof options.trace === "object" && options.trace.dir) || process.env.EXTKIT_TRACE_DIR || join(rootDir, ".extkit", "traces");
  const recorder = new TraceRecorder();
  const openPages = new Map<number, TestExtensionPage>();
  let pageCount = 0;
  /** The helper page the storage and permission helpers run in is not the test's, so it gets no number and is not in a trace. */
  const newPageIndex = (url = "") => (url.endsWith(TEST_BRIDGE_PAGE) ? 0 : ++pageCount);
  /** Reads what a page logged and requested itself, for pages the browser cannot report on (Firefox extension pages). */
  const pullers = new Map<number, () => Promise<void>>();
  const registerPage = (index: number, page: TestExtensionPage) => {
    if (index === 0) return;
    openPages.set(index, page);
    const closePage = page.close;
    page.close = async () => {
      openPages.delete(index);
      await closePage();
    };
  };
  const within = <T,>(ms: number, work: Promise<T>): Promise<T> =>
    Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms).unref?.())]);
  const saveTrace = (name = "trace", error?: unknown): Promise<string> =>
    (async () => {
      for (const pull of pullers.values()) await within(5000, pull()).catch(() => {});
    })().then(() =>
    writeTrace(
      traceDir,
      { name, browser: build.browser, extensionId: launched.extensionId, error: error === undefined ? undefined : error instanceof Error ? (error.stack ?? error.message) : String(error) },
      recorder,
      [...openPages].map(([index, page]) => ({
        index,
        read: async () => {
          const piece = <T,>(work: () => Promise<T>): Promise<T | undefined> => within(8000, work()).catch(() => undefined);
          const url = await piece(() => page.evaluate<string>(() => location.href));
          const title = await piece(() => page.evaluate<string>(() => document.title));
          const png = await piece(() => page.screenshot());
          const html = await piece(() => page.evaluate<string>(() => document.documentElement.outerHTML.slice(0, 2_000_000)));
          return { url: url ?? page.url, title: title ?? "", png, html };
        },
      })),
    ));
  const withTrace = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const folder = await saveTrace(name, err).catch(() => undefined);
      if (folder && err instanceof Error) err.message += `\n[extkit test] Trace saved in ${folder}`;
      throw err;
    }
  };
  const traceApi = { saveTrace: (name?: string) => saveTrace(name), withTrace };

  // --- scripts that run first in a page ---------------------------------------------------------------------------------------
  const initScripts: string[] = [];
  const writeInitFile = () => injector?.add("extkit-init.js", initScripts.map((s) => `(function () {\n${s}\n})();\n`).join(""));
  const initApi = {
    addInitScript: async (script: string | ((...args: never[]) => void), ...args: unknown[]) => {
      initScripts.push(typeof script === "function" ? `(${script.toString()})(${args.map((a) => JSON.stringify(a) ?? "undefined").join(",")});` : script);
      await writeInitFile(); // Firefox: the file the extension's pages load first
    },
    clearInitScripts: async () => {
      initScripts.length = 0;
      await writeInitFile();
    },
    installClock: async (clockOptions: Omit<FakeClockOptions, "now"> & { now?: number | Date | undefined } = {}) => {
      const now = clockOptions.now instanceof Date ? clockOptions.now.getTime() : clockOptions.now;
      initScripts.push(fakeClockSource({ now, run: clockOptions.run }));
      await writeInitFile();
    },
  };

  // --- network routes -------------------------------------------------------------------------------------------------------
  const routes = new RouteTable();
  type Mocker = { enable(): Promise<void>; disable(): Promise<void> };
  let mocker: (Mocker & { dispose?(): Promise<void> }) | undefined;
  let mockerOn: Promise<void> | undefined;
  /** Set by the browser branch below: how to make the mocker for this browser. */
  let makeMocker: (() => Mocker) | undefined;
  const turnOn = () => {
    mocker ??= makeMocker?.();
    if (!mocker) throw new Error("[extkit test] This browser cannot answer requests.");
    return (mockerOn ??= mocker.enable());
  };
  const turnOff = async () => {
    mockerOn = undefined;
    await mocker?.disable();
  };
  // Firefox: the extension's own files cannot be watched or answered per request, so a route that names them replaces the files in the build folder (see file-overrides.ts).
  const fileOverrides = targetBrowser === "firefox" ? new FileOverrides(build.outDir) : undefined;
  openCleanups.push(() => fileOverrides?.restoreAll());
  const overrideExtensionFiles = async (pattern: RoutePattern, handler: RouteHandler, named: string): Promise<Array<() => Promise<void>>> => {
    if (!fileOverrides) return [];
    // A glob must name the extension's address to touch its files (`*` alone is for web requests); a RegExp is tested against the full address, as for any route.
    const spec = typeof pattern === "string" || pattern instanceof RegExp ? { url: pattern } : pattern;
    const byName = typeof spec.url === "string" ? spec.url.startsWith("moz-extension:") : true;
    if (!byName) return [];
    const uuid = launched.extensionUuid;
    if (!uuid) throw new Error("[extkit test] Firefox has not told the test the address of the extension, so its files cannot be routed.");
    const matches = matcher(pattern);
    const undo: Array<() => Promise<void>> = [];
    let found = 0;
    for (const rel of listFiles(build.outDir)) {
      if (rel === "manifest.json" || rel === TEST_BRIDGE_PAGE) continue;
      const url = `moz-extension://${uuid}/${rel}`;
      const request: RouteRequest = { url, method: "GET", headers: {} };
      if (!matches(request)) continue;
      found++;
      const result = typeof handler === "function" ? await handler(request) : handler;
      if (result === undefined || result === "continue") continue;
      const gone = result === "abort" || (typeof result === "object" && "abort" in result) || ((result as RouteResponse).status ?? 200) >= 400;
      undo.push(await fileOverrides.apply(rel, gone ? null : buildResponse(result as RouteResponse).body));
    }
    if (found === 0 && named.startsWith("moz-extension:")) {
      throw new Error(`[extkit test] No file of the extension matches ${named}. The files are the ones in ${build.outDir}, at moz-extension://${uuid}/<path>.`);
    }
    return undo;
  };
  const route = async (pattern: RoutePattern, handler: RouteHandler): Promise<RouteHandle> => {
    const named = typeof pattern === "string" ? pattern : pattern instanceof RegExp ? "" : typeof pattern.url === "string" ? pattern.url : "";
    const undoFiles = await overrideExtensionFiles(pattern, handler, named);
    // A glob that names the extension only has files to answer: there is nothing to intercept on the network.
    if (targetBrowser === "firefox" && named.startsWith("moz-extension:")) {
      return {
        requests: [],
        unroute: () => {
          for (const undo of undoFiles) void undo();
        },
      };
    }
    const handle = routes.add(pattern, handler);
    try {
      await turnOn();
    } catch (err) {
      handle.unroute();
      throw err;
    }
    return {
      requests: handle.requests,
      unroute: () => {
        handle.unroute();
        for (const undo of undoFiles) void undo();
        if (routes.size === 0) void turnOff();
      },
    };
  };
  const unrouteAll = async () => {
    routes.clear();
    await fileOverrides?.restoreAll();
    await turnOff();
  };
  openCleanups.push(async () => {
    routes.clear();
    await mocker?.disable().catch(() => {});
    await (mocker as { dispose?(): Promise<void> } | undefined)?.dispose?.().catch(() => {});
  });

  /** Opens the bridge page the first time it is needed, and keeps it open for the rest of the test. */
  /** The first new tab that has an address of its own (a new tab starts as about:blank) and is the one asked for. */
  const waitForNewTab = async (
    list: () => Promise<Array<{ id: string; url: string }>>,
    options?: { url?: string | RegExp; timeoutMs?: number },
  ): Promise<{ id: string; url: string }> => {
    const timeoutMs = options?.timeoutMs ?? 10_000;
    const deadline = Date.now() + timeoutMs;
    const wanted = (url: string) => options?.url === undefined || (typeof options.url === "string" ? url === options.url : options.url.test(url));
    for (;;) {
      const fresh = (await list()).filter((t) => !t.url.endsWith(TEST_BRIDGE_PAGE));
      const seen = fresh.map((t) => t.url);
      const match = fresh.find((t) => t.url && t.url !== "about:blank" && wanted(t.url));
      if (match) return match;
      if (Date.now() >= deadline) {
        throw new Error(`[extkit test] waitForPage: ${seen.length ? `the action opened ${seen.join(", ")}, but none matched` : "the action did not open a page"} within ${timeoutMs} ms.`);
      }
      await Bun.sleep(50);
    }
  };
  /** Waits until an adopted page has loaded (the pages that `openPage` makes are waited for as they open). */
  const waitUntilLoaded = async (page: TestExtensionPage, url: string, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if ((await page.evaluate<string>("document.readyState").catch(() => "")) === "complete") return;
      if (Date.now() >= deadline) throw new Error(`[extkit test] The page ${url} did not finish loading within ${timeoutMs} ms.`);
      await Bun.sleep(50);
    }
  };
  const bridgeFor = (openPage: (url: string) => Promise<TestExtensionPage>) => {
    let bridge: Promise<TestExtensionPage> | undefined;
    const open = async () => {
      if (!bridge) {
        // The address of any page of the extension has the origin the bridge page lives at.
        const any = new URL(
          resolveExtensionPageUrl("popup", build.browser, launched.extensionId, launched.profileDir, build.outDir, launched.extensionUuid),
        );
        // `origin` is "null" for moz-extension: addresses, so the parts are put together by hand.
        bridge = openPage(`${any.protocol}//${any.host}/${TEST_BRIDGE_PAGE}`);
      }
      return bridge;
    };
    openCleanups.push(async () => {
      if (bridge) await (await bridge).close().catch(() => {});
    });
    return {
      evaluate: async (fn: string | ((...args: never[]) => unknown), ...args: unknown[]) => (await open()).evaluate(fn as never, ...args),
      evaluateWithUserGesture: async (fn: (...args: never[]) => unknown, ...args: unknown[]) => (await open()).evaluateWithUserGesture(fn as never, ...args),
    };
  };
  const helpersFor = (bridge: ReturnType<typeof bridgeFor>) => {
    return {
      storage: createStorageHelpers(bridge.evaluate as never),
      permissions: createPermissionsHelpers(bridge.evaluate as never, bridge.evaluateWithUserGesture as never),
      clipboard: createClipboardHelpers(bridge.evaluate as never, bridge.evaluateWithUserGesture as never),
    };
  };

  const waitForContentScript = async (
    page: TestExtensionPage,
    selectorOrMarker?: string,
    timeoutMs = 5000,
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await page
        .evaluate((marker?: string) => {
          if (marker) {
            return Boolean(
              document.querySelector(marker) || (globalThis as Record<string, unknown>)[marker],
            );
          }
          const hosts = (globalThis as Record<string, unknown>).__extkitShadowHosts as
            | { size?: number }
            | undefined;
          return Boolean(
            (hosts && typeof hosts.size === "number" && hosts.size > 0) ||
              document.documentElement?.dataset?.extkitLoaded,
          );
        }, selectorOrMarker)
        .catch(() => false);
      if (ok) return true;
      await Bun.sleep(100);
    }
    throw new Error(
      `[extkit test] Timed out after ${timeoutMs}ms waiting for content script${selectorOrMarker ? ` (${selectorOrMarker})` : ""}.`,
    );
  };

  if (build.browser === "firefox") {
    const bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${debugPort}/session`, 5000);
    // Pages go through BiDi; the background, which BiDi does not see, has its fetch replaced (best effort: an extension without a background page has none).
    makeMocker = () => {
      const pages = new FirefoxNetworkMocker(bidi, routes);
      const background = new FirefoxBackgroundMocker((expression) => bridge.evaluate(expression), routes);
      return {
        enable: async () => {
          await pages.enable();
          await background.enable();
        },
        disable: async () => {
          await Promise.all([pages.disable(), background.disable()]);
        },
      };
    };
    openCleanups.push(() => bidi.close());
    /** Stops a launch that cannot be finished: the browser, its profile and the files of the test go away, and the error reaches the caller. */
    const abandon = async (err: unknown): Promise<never> => {
      for (const fn of openCleanups) await Promise.resolve(fn()).catch(() => {});
      launched.kill();
      await dropProfile();
      throw err;
    };
    // The client that installed the extension may still be ending its session, and Firefox allows one at a time: this waits for it.
    try {
      await startBidiSession(bidi);
      if (!launched.extensionId) {
        throw new Error("[extkit test] Firefox did not accept the extension, so there is nothing to test. Run again with EXTKIT_DEBUG=1 and read .extkit/browser.log.");
      }
      launched.extensionUuid ??= await waitForExtensionUuid(bidi, launched.extensionId);
      if (options.closeSidebar) await closeFirefoxSidebar(bidi).catch(() => false);
    } catch (err) {
      return abandon(err);
    }
    // What the pages log and request (when a trace is wanted): the events say which tab they come from, and a tab's number is made when it opens.
    const tabIndex = new Map<string, number>();
    if (traceOn) {
      const context = (p: unknown) => (p as { context?: string; source?: { context?: string } }).context ?? (p as { source?: { context?: string } }).source?.context ?? "";
      bidi.onEvent("log.entryAdded", (p) => {
        const e = p as { level?: string; text?: string; type?: string };
        const index = tabIndex.get(context(p));
        if (index !== undefined) recorder.addConsole(index, e.type === "javascript" && e.level === "error" ? "exception" : (e.level ?? "log"), e.text ?? "");
      });
      bidi.onEvent("network.beforeRequestSent", (p) => {
        const e = p as { request?: { request?: string; method?: string; url?: string } };
        const index = tabIndex.get(context(p));
        if (index !== undefined && e.request?.request) recorder.request(e.request.request, index, e.request.method ?? "GET", e.request.url ?? "");
      });
      bidi.onEvent("network.responseCompleted", (p) => {
        const e = p as { request?: { request?: string }; response?: { status?: number } };
        if (e.request?.request && typeof e.response?.status === "number") recorder.response(e.request.request, e.response.status);
      });
      bidi.onEvent("network.fetchError", (p) => {
        const e = p as { request?: { request?: string }; errorText?: string };
        if (e.request?.request) recorder.failed(e.request.request, e.errorText ?? "failed");
      });
      await bidi.subscribe(["log.entryAdded", "network.beforeRequestSent", "network.responseCompleted", "network.fetchError"]).catch(() => {});
    }

    const openPage = async (urlOrPage: string | ExtensionPageShorthand): Promise<TestExtensionPage> => {
      const url = resolveExtensionPageUrl(
        urlOrPage,
        build.browser,
        launched.extensionId,
        launched.profileDir,
        build.outDir,
        launched.extensionUuid,
      );
      const created = await bidi.send<{ context: string }>("browsingContext.create", {
        type: "tab",
      });
      const context = created.context;
      const pageIndex = newPageIndex(url);
      if (pageIndex > 0) tabIndex.set(context, pageIndex);
      // Scripts for pages that are not the extension's go through the browser's own preload; the extension's pages load the file (see `addInitScript`).
      if (pageIndex > 0 && !url.startsWith("moz-extension:")) {
        for (const source of initScripts) {
          await bidi.send("script.addPreloadScript", { functionDeclaration: `() => {\n${source}\n}`, contexts: [context] });
        }
      }
      // The browser reports no console or requests for an extension page: the page itself collected them (see `createHtmlInjector`), and they are read at save time.
      if (traceOn && pageIndex > 0 && url.startsWith("moz-extension:")) {
        pullers.set(pageIndex, async () => {
          const res = await bidi.send<{ result?: BidiRemoteValue }>("script.evaluate", {
            expression: "JSON.stringify(window.__extkitTrace || null)",
            target: { context },
            awaitPromise: false,
          });
          const text = deserializeBidiValue(res.result) as string | null;
          if (text) recorder.setPagePull(pageIndex, JSON.parse(text) as PagePull);
        });
      }
      await bidi.send("browsingContext.navigate", { context, url, wait: "complete" });
      return adoptContext(context, url, pageIndex);
    };

    /** Gives a page handle for a tab that exists (made by `openPage`, or opened by the extension). */
    const adoptContext = async (context: string, url: string, pageIndex: number): Promise<TestExtensionPage> => {
      const evaluate = async <T = unknown>(
        fnOrExpr: string | ((...args: never[]) => T),
        ...args: unknown[]
      ): Promise<T> => {
        const res = await bidi.send<{
          type: string;
          result?: BidiRemoteValue;
          exceptionDetails?: { text?: string };
        }>("script.evaluate", {
          expression: serializeEvalExpression(fnOrExpr, args),
          target: { context },
          awaitPromise: true,
          // A page action waits inside the page for as long as its own timeout says: the request must outlast it (Chrome's evaluate allows the same 30 s).
        }, 30_000);
        if (res.exceptionDetails) {
          throw new Error(res.exceptionDetails.text ?? "BiDi script.evaluate failed");
        }
        return deserializeBidiValue(res.result) as T;
      };
      // Firefox only lets `permissions.request` and the like run inside an input handler, and neither script.evaluate nor user
      // activation counts as one. So the code is attached to a button of the page, and a real click is sent to it.
      const evaluateWithUserGesture = async <T = unknown>(
        fnOrExpr: string | ((...args: never[]) => T),
        ...args: unknown[]
      ): Promise<T> => {
        const call = serializeEvalExpression(fnOrExpr, args);
        await evaluate(`(() => {
          document.getElementById("extkit-gesture")?.remove();
          const button = document.createElement("button");
          button.id = "extkit-gesture";
          button.textContent = "go";
          button.style.cssText = "position:fixed;left:0;top:0;width:120px;height:40px;z-index:2147483647";
          button.addEventListener("click", () => {
            let started;
            try { started = Promise.resolve(${call}); } catch (e) { started = Promise.reject(e); }
            window.__extkitGesture = started.then((v) => JSON.stringify({ ok: true, v: v === undefined ? null : v }), (e) => JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
          });
          document.body.append(button);
          return true;
        })()`);
        await bidi.send("input.performActions", {
          context,
          actions: [
            {
              type: "pointer",
              id: "extkit-mouse",
              parameters: { pointerType: "mouse" },
              actions: [
                { type: "pointerMove", x: 60, y: 20 },
                { type: "pointerDown", button: 0 },
                { type: "pointerUp", button: 0 },
              ],
            },
          ],
        });
        const outcome = JSON.parse(await evaluate<string>("window.__extkitGesture")) as { ok: boolean; v?: unknown; error?: string };
        await evaluate(`document.getElementById("extkit-gesture")?.remove(); delete window.__extkitGesture; true`);
        if (!outcome.ok) throw new Error(outcome.error ?? "the call failed");
        return outcome.v as T;
      };
      const events = createPageEvents(evaluate as never);
    let viewportConstrained = false;
    const bringToFront = async () => {
      try {
        await bidi.send("browsingContext.activate", { context });
      } catch (error) {
        // An extension page is in a privileged scope, where the protocol cannot activate a tab: the browser's own context selects the tab instead.
        if (!/privileged scope/i.test(String(error instanceof Error ? error.message : error))) throw error;
        let previous = "";
        await selectFirefoxTab(
          bidi,
          async (name) => {
            previous = await evaluate<string>("window.name");
            await evaluate(`window.name = ${JSON.stringify(name)}`);
          },
          async () => void (await evaluate(`window.name = ${JSON.stringify(previous)}`)),
        );
      }
      await untilVisible(evaluate as never);
    };
    const navigation = createNavigation(evaluate as never, (u) => resolveExtensionPageUrl(u, build.browser, launched.extensionId, launched.profileDir, build.outDir, launched.extensionUuid));
    const page: TestExtensionPage = {
      ...navigation,
      on: events.on,
        url,
        bringToFront,
        evaluate,
        evaluateWithUserGesture,
        cdp: {
          send: async () => {
            throw new Error("[extkit test] page.cdp is the Chrome DevTools Protocol, so it works in Chrome only. Firefox has no such protocol; use evaluate, or the WebDriver BiDi tools of extkitjs/puppeteer.");
          },
          on: () => {
            throw new Error("[extkit test] page.cdp is the Chrome DevTools Protocol, so it works in Chrome only.");
          },
        },
        clock: createPageClock(evaluate as never),
        ...createPageActions(
          evaluate as never,
          createRealInput(bidiInputBackend((actions) => bidi.send("input.performActions", { context, actions }))),
          (op, t, a) => firefoxPierceRun(bidi, context, op, t, a),
        ),
        waitForContentScript: (marker, timeoutMs) => waitForContentScript(page, marker, timeoutMs),
        setReducedMotion: async (value) => {
          if (value === (options.reducedMotion ?? "system")) return;
          throw new Error(`[extkit test] Firefox sets reduced motion for the whole browser when it starts. Start it that way: launchTestExtension({ reducedMotion: "${value === "system" ? "no-preference" : value}" }).`);
        },
        setForcedColors: async () => {
          throw new Error("[extkit test] Firefox cannot be made to report forced colours. Test it in Chrome.");
        },
        setColorScheme: async (scheme) => {
          const want = options.colorScheme ?? "system";
          if (scheme === want) return;
          throw new Error(`[extkit test] Firefox sets the colour scheme for the whole browser when it starts. Start it that way: launchTestExtension({ colorScheme: "${scheme === "system" ? "light" : scheme}" }).`);
        },
        setInputFiles: async (target, files, uploadOptions) => {
          // Firefox refuses `input.setFiles` on an extension page (it counts as privileged), so the files are built in the page from their bytes, which the page
          // cannot tell from chosen ones: name, type, size and content are the same. (The path is not exposed to a page in any browser.)
          const paths = uploadPaths(files);
          await markFileInput(evaluate as never, target, uploadOptions?.timeoutMs);
          try {
          const parts = await Promise.all(paths.map(async (p) => ({ name: basename(p), type: Bun.file(p).type.split(";")[0] ?? "", base64: Buffer.from(await Bun.file(p).arrayBuffer()).toString("base64") })));
          await evaluate(
            (mark: string, list: Array<{ name: string; type: string; base64: string }>) => {
              const input = document.querySelector(mark) as HTMLInputElement;
              input.removeAttribute("data-extkit-target");
              const transfer = new DataTransfer();
              for (const f of list) {
                const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
                transfer.items.add(new File([bytes], f.name, { type: f.type }));
              }
              input.files = transfer.files;
              input.dispatchEvent(new Event("input", { bubbles: true }));
              input.dispatchEvent(new Event("change", { bubbles: true }));
            },
            FILE_INPUT_MARK,
            parts,
          );
          } finally {
            await evaluate(`document.querySelector(${JSON.stringify(FILE_INPUT_MARK)})?.removeAttribute("data-extkit-target")`).catch(() => {});
          }
        },
        setViewportSize: async (width, height) => {
          // Firefox will not set the viewport of an extension page (it counts as privileged), so the window is resized instead, then made larger by
          // what its frame takes, read from the page, so the viewport ends up this size.
          const { clientWindows } = await bidi.send<{ clientWindows: Array<{ clientWindow: string; active: boolean }> }>("browser.getClientWindows", {});
          const win = (clientWindows.find((w) => w.active) ?? clientWindows[0])?.clientWindow;
          if (!win) throw new Error("[extkit test] Firefox has no window to resize.");
          const setWindow = (w: number, h: number) => bidi.send("browser.setClientWindowState", { clientWindow: win, state: "normal", width: w, height: h });
          const read = () => evaluate<{ w: number; h: number; ow: number; oh: number }>(() => ({ w: window.innerWidth, h: window.innerHeight, ow: window.outerWidth, oh: window.outerHeight }));
          // Firefox will not make a window narrower than about 500 pixels, but the element that shows the page can be any size inside the window: it is fixed to this size from the
          // browser's own context, and the page reports it as its viewport. A size set that way is taken off again before the window is resized.
          const constrain = (size: { width: number; height: number } | null) =>
            constrainFirefoxTab(
              bidi,
              async (name) => {
                previousName = await evaluate<string>("window.name");
                await evaluate(`window.name = ${JSON.stringify(name)}`);
              },
              async () => void (await evaluate(`window.name = ${JSON.stringify(previousName)}`)),
              size,
            );
          let previousName = "";
          const settle = async (): Promise<boolean> => {
            for (const until = Date.now() + 1500; Date.now() < until; await Bun.sleep(25)) {
              const inner = await read();
              if (inner.w === width && inner.h === height) return true;
            }
            return false;
          };
          if (viewportConstrained) {
            await constrain(null);
            viewportConstrained = false;
          }
          if (width < FIREFOX_MIN_WINDOW_WIDTH) {
            if (await constrain({ width, height })) {
              viewportConstrained = true;
              if (await settle()) return;
            }
            const got = await evaluate<string>(() => `${window.innerWidth}x${window.innerHeight}`);
            throw new Error(`[extkit test] Firefox made the viewport ${got}, not ${width}x${height}, even with the page's own element set to that size.`);
          }
          await setWindow(width, height);
          for (let attempt = 0; attempt < 3; attempt++) {
            // Firefox reports a new window size a moment after it was set, so the first read can still be the old one: look again until it is this size
            // (or 600 ms have passed) before working out how much the frame takes.
            let inner = await read();
            for (const until = Date.now() + 600; !(inner.w === width && inner.h === height) && Date.now() < until; ) {
              await Bun.sleep(25);
              inner = await read();
            }
            if (inner.w === width && inner.h === height) return;
            await setWindow(inner.ow + (width - inner.w), inner.oh + (height - inner.h));
          }
          const got = await evaluate<string>(() => `${window.innerWidth}x${window.innerHeight}`);
          throw new Error(`[extkit test] Firefox made the viewport ${got}, not ${width}x${height}: it will not make a window smaller than about 500 pixels wide. Use a larger size, or Chrome, where the size is emulated and can be any.`);
        },
        screenshot: async (shot) => {
          const res = await bidi.send<{ data: string }>("browsingContext.captureScreenshot", {
            context,
            origin: shot?.fullPage ? "document" : "viewport",
          });
          return finishScreenshot(new Uint8Array(Buffer.from(res.data, "base64")), shot?.path);
        },
        close: async () => {
          events.stopEvents();
          await bidi.send("browsingContext.close", { context }).catch(() => {});
        },
      };
      registerPage(pageIndex, page);
      return page;
    };

    // Firefox does not list the background among the realms BiDi can run code in, so its code runs through the test's own extension page.
    const bridge = bridgeFor(openPage);
    // The test starts when a page of the extension answers, and, if the manifest has a background page, when that is running too.
    try {
      await bridge.evaluate("1");
      let manifest: unknown;
      try { manifest = JSON.parse(await Bun.file(join(build.outDir, "manifest.json")).text()); } catch { /* no manifest to read */ }
      if (declaresBackgroundPage(manifest)) {
        await waitForBackground(async () => (await bridge.evaluate(BACKGROUND_READY_EXPRESSION)) === true);
      }
    } catch (err) {
      return abandon(err);
    }
    const firefoxWorker = {
      evaluate: <T = unknown>(fnOrExpr: string | ((...args: never[]) => T), ...args: unknown[]): Promise<T> =>
        bridge.evaluate(inBackground(serializeEvalExpression(fnOrExpr, args))) as Promise<T>,
    };
    // While a download is awaited, the background's `downloads.download` is called without `saveAs`, so the file goes to the download folder instead of a dialog nobody answers.
    // The code runs with the background window's variables in scope (see inBackground), so `browser` and `chrome` in it are the background's own.
    downloadHooks = {
      before: async () => void (await firefoxWorker.evaluate(SAVE_AS_PATCH)),
      after: async () => void (await firefoxWorker.evaluate(SAVE_AS_RESTORE)),
    };
    return {
      browser: build.browser,
      outDir: build.outDir,
      extensionId: launched.extensionId,
      debugPort,
      browserPid: launched.pid,
      downloadDir,
      waitForDownload,
      ...traceApi,
      ...initApi,
      openPage,
      waitForPage: async (action, pageOptions) => {
        const top = async () => (await bidi.send<{ contexts?: Array<{ context: string; url: string }> }>("browsingContext.getTree", {})).contexts ?? [];
        const before = new Set((await top()).map((c) => c.context));
        await action();
        const found = await waitForNewTab(async () => (await top()).filter((c) => !before.has(c.context)).map((c) => ({ id: c.context, url: c.url })), pageOptions);
        const page = await adoptContext(found.id, found.url, newPageIndex(found.url));
        await waitUntilLoaded(page, found.url, pageOptions?.timeoutMs);
        return page;
      },
      pages: async () => (await bidi.send<{ contexts?: Array<{ url: string }> }>("browsingContext.getTree", {})).contexts?.filter((c) => !c.url.endsWith(TEST_BRIDGE_PAGE)).map((c) => ({ url: c.url })) ?? [],
      waitForContentScript,
      serviceWorker: firefoxWorker,
      stopBackground: async () => {
        if (!launched.extensionId) throw new Error("[extkit test] Firefox did not report the extension's id, so its background cannot be stopped.");
        await stopFirefoxBackground(bidi, launched.extensionId);
      },
      route,
      unrouteAll,
      ...helpersFor(bridge),
      close: async () => {
        for (const fn of openCleanups) await fn();
        launched.kill();
        virtualDisplay?.stop(); // the screen goes after the browser that draws on it
        await dropProfile();
      },
    };
  }

  const versionRes = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
  const versionMeta = (await versionRes.json()) as { webSocketDebuggerUrl?: string };
  if (!versionMeta.webSocketDebuggerUrl) {
    launched.kill();
    await dropProfile();
    throw new Error(`[extkit test] Missing CDP browser WebSocket URL on port ${debugPort}.`);
  }
  const browserClient = await WebDriverBiDiClient.connect(versionMeta.webSocketDebuggerUrl, 5000);
  openCleanups.push(() => browserClient.close());
  // What the pages log and request (when a trace is wanted): a tab is attached when it opens, and its events say which session they come from.
  const traceSessions = new Map<string, number>();
  if (traceOn) {
    const text = (args: Array<{ value?: unknown; description?: string; type?: string }> | undefined) =>
      (args ?? []).map((a) => (a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : (a.description ?? a.type ?? ""))).join(" ");
    browserClient.onEvent("Runtime.consoleAPICalled", (p, sid) => {
      const index = sid ? traceSessions.get(sid) : undefined;
      const e = p as { type?: string; args?: Array<{ value?: unknown; description?: string; type?: string }> };
      if (index !== undefined) recorder.addConsole(index, e.type === "warning" ? "warn" : (e.type ?? "log"), text(e.args));
    });
    browserClient.onEvent("Runtime.exceptionThrown", (p, sid) => {
      const index = sid ? traceSessions.get(sid) : undefined;
      const d = (p as { exceptionDetails?: { text?: string; url?: string; lineNumber?: number; exception?: { description?: string } } }).exceptionDetails;
      if (index !== undefined && d) recorder.addConsole(index, "exception", d.exception?.description ?? `${d.text ?? "Uncaught"} (${d.url ?? ""}:${d.lineNumber ?? 0})`);
    });
    browserClient.onEvent("Log.entryAdded", (p, sid) => {
      const index = sid ? traceSessions.get(sid) : undefined;
      const e = (p as { entry?: { level?: string; text?: string; url?: string } }).entry;
      if (index !== undefined && e) recorder.addConsole(index, e.level === "warning" ? "warn" : (e.level ?? "log"), `${e.text ?? ""}${e.url ? ` (${e.url})` : ""}`);
    });
    browserClient.onEvent("Network.requestWillBeSent", (p, sid) => {
      const index = sid ? traceSessions.get(sid) : undefined;
      const e = p as { requestId?: string; request?: { method?: string; url?: string } };
      if (index !== undefined && e.requestId) recorder.request(`${sid}:${e.requestId}`, index, e.request?.method ?? "GET", e.request?.url ?? "");
    });
    browserClient.onEvent("Network.responseReceived", (p, sid) => {
      const e = p as { requestId?: string; response?: { status?: number } };
      if (e.requestId && typeof e.response?.status === "number") recorder.response(`${sid}:${e.requestId}`, e.response.status);
    });
    browserClient.onEvent("Network.loadingFailed", (p, sid) => {
      const e = p as { requestId?: string; errorText?: string; canceled?: boolean };
      if (e.requestId) recorder.failed(`${sid}:${e.requestId}`, `${e.errorText ?? "failed"}${e.canceled ? " (cancelled)" : ""}`);
    });
  }
  await browserClient.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  const chromeMocker = new ChromeNetworkMocker(versionMeta.webSocketDebuggerUrl, routes);
  makeMocker = () => chromeMocker;
  openCleanups.unshift(() => chromeMocker.dispose());

  // Tabs share one window, as in a person's browser (`tabs.query({ currentWindow: true })` sees them all). The tab in front is visible; the ones behind are hidden to the
  // browser (no animation frames, throttled timers). A page is brought to the front when the test uses it, so it is never hidden while a test works on it.
  let frontTarget: string | undefined;
  const openPage = async (urlOrPage: string | ExtensionPageShorthand): Promise<TestExtensionPage> => {
    const url = resolveExtensionPageUrl(
      urlOrPage,
      build.browser,
      launched.extensionId,
      launched.profileDir,
      build.outDir,
      launched.extensionUuid,
    );
    // With routes set, the tab is created blank, intercepted, and only then sent to its address, so its first requests are answered too.
    // A trace is the same: the tab is attached while it is blank, so what the page logs while it loads is recorded too.
    const intercepted = routes.size > 0;
    const pageIndex = newPageIndex(url);
    // Scripts to run first are the same: they are put on the blank tab, and the tab is sent to its address after.
    const ownSession = pageIndex > 0 && (traceOn || initScripts.length > 0);
    const { targetId } = await browserClient.send<{ targetId: string }>("Target.createTarget", {
      url: intercepted || ownSession ? "about:blank" : url,
    });
    frontTarget = targetId;
    let traceSession: string | undefined;
    if (ownSession) {
      traceSession = (await browserClient.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true })).sessionId;
      if (traceOn) {
        traceSessions.set(traceSession, pageIndex);
        for (const method of ["Runtime.enable", "Network.enable", "Log.enable"]) await browserClient.send(method, {}, 5000, traceSession);
      }
      if (initScripts.length > 0) await browserClient.send("Page.enable", {}, 5000, traceSession);
      for (const source of initScripts) await browserClient.send("Page.addScriptToEvaluateOnNewDocument", { source }, 5000, traceSession);
    }
    if (intercepted) {
      await chromeMocker.attachNow(targetId);
      const sessionId = chromeMocker.sessionFor(targetId);
      if (!sessionId || !chromeMocker.connection) throw new Error("[extkit test] Could not attach to the new page to answer its requests.");
      await chromeMocker.connection.send("Page.navigate", { url }, 10_000, sessionId);
    } else if (traceSession) {
      await browserClient.send("Page.navigate", { url }, 10_000, traceSession);
    }
    return adoptPage(targetId, url, pageIndex);
  };

  /** Gives a page handle for a tab that exists (made by `openPage`, or opened by the extension). */
  const adoptPage = async (targetId: string, url: string, pageIndex: number): Promise<TestExtensionPage> => {
    let pageWsUrl: string | undefined;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const targets = await fetchCdpTargets(debugPort);
      const match = targets.find((t) => t.id === targetId && t.webSocketDebuggerUrl);
      if (match?.webSocketDebuggerUrl) {
        pageWsUrl = match.webSocketDebuggerUrl;
        break;
      }
      await Bun.sleep(50);
    }
    if (!pageWsUrl) {
      throw new Error(`[extkit test] Could not attach to page target ${targetId}.`);
    }

    // An action may wait for an element for a few seconds, so a call to a page has longer than a call to a browser.
    const toFront = async () => {
      if (frontTarget === targetId) return;
      frontTarget = targetId;
      await browserClient.send("Target.activateTarget", { targetId }).catch(() => {});
      // The page needs a moment to learn it is visible again.
      for (let i = 0; i < 20; i++) {
        if ((await cdpEvaluate<string>(pageWsUrl!, "document.visibilityState", [], 3000).catch(() => "visible")) === "visible") break;
        await Bun.sleep(25);
      }
    };
    const evaluate = async <T = unknown>(fnOrExpr: string | ((...args: never[]) => T), ...args: unknown[]): Promise<T> => {
      await toFront();
      return cdpEvaluate(pageWsUrl!, fnOrExpr, args, 30_000);
    };
    let emulation: WebDriverBiDiClient | undefined;
    // Media features are set together (a call replaces the list), so what was set is kept here.
    const media = new Map<string, string>();
    const applyMedia = async (feature: string, value: string) => {
      // Like the viewport, an emulation lasts as long as the connection that set it.
      emulation ??= await retryAttempts(() => WebDriverBiDiClient.connect(pageWsUrl!, 3000));
      if (value === "system") media.delete(feature);
      else media.set(feature, value);
      await emulation.send("Emulation.setEmulatedMedia", { features: [...media].map(([name, v]) => ({ name, value: v })) });
    };
    // Input events go over one connection that stays open until the page closes (the pointer position and the held keys are the page's, not a call's).
    let inputClient: Promise<WebDriverBiDiClient> | undefined;
    const inputSend = async (method: string, params: Record<string, unknown>) => {
      inputClient ??= retryAttempts(() => WebDriverBiDiClient.connect(pageWsUrl!, 3000));
      return (await inputClient).send(method, params, 30_000);
    };
    const sendInput = async (method: string, params: Record<string, unknown>) => {
      await toFront();
      inputClient ??= retryAttempts(() => WebDriverBiDiClient.connect(pageWsUrl!, 3000));
      return (await inputClient).send(method, params, 30_000);
    };
    // Raw commands of the test go over their own connection, so what the test enables or sets does not mix with the helpers' own.
    let cdpClient: Promise<WebDriverBiDiClient> | undefined;
    const cdpConnection = () => (cdpClient ??= retryAttempts(() => WebDriverBiDiClient.connect(pageWsUrl!, 3000)));
    const cdpListeners: Array<() => void> = [];
    const events = createPageEvents(evaluate as never);
    const bringToFront = async () => {
      frontTarget = targetId;
      await inputSend("Page.bringToFront", {});
      await untilVisible(evaluate as never);
    };
    const navigation = createNavigation(evaluate as never, (u) => resolveExtensionPageUrl(u, build.browser, launched.extensionId, launched.profileDir, build.outDir, launched.extensionUuid));
    const page: TestExtensionPage = {
      ...navigation,
      on: events.on,
      url,
      bringToFront,
      evaluate,
      evaluateWithUserGesture: (fnOrExpr, ...args) => cdpEvaluate(pageWsUrl!, fnOrExpr, args, 30_000, true),
      cdp: {
        send: async <T,>(method: string, params: Record<string, unknown> = {}) => (await (await cdpConnection()).send(method, params, 30_000)) as T,
        on: (event, listener) => {
          // The connection is made at once, so the event is not missed; a failure to connect surfaces on the next send.
          let stop: (() => void) | undefined;
          let stopped = false;
          void cdpConnection().then((c) => {
            if (!stopped) stop = c.onEvent(event, (params) => listener(params));
          }, () => {});
          const off = () => {
            stopped = true;
            stop?.();
          };
          cdpListeners.push(off);
          return off;
        },
      },
      clock: createPageClock(evaluate as never),
      ...createPageActions(evaluate as never, createRealInput(chromeInputBackend(sendInput)), async (op, t, a) => chromePierceRun(await cdpConnection(), op, t, a)),
      waitForContentScript: (marker, timeoutMs) => waitForContentScript(page, marker, timeoutMs),
      setColorScheme: (scheme) => applyMedia("prefers-color-scheme", scheme),
      setReducedMotion: (value) => applyMedia("prefers-reduced-motion", value),
      setForcedColors: (value) => applyMedia("forced-colors", value),
      setInputFiles: async (target, files, uploadOptions) => {
        const paths = uploadPaths(files);
        await markFileInput(evaluate as never, target, uploadOptions?.timeoutMs);
        // The mark is on the page only while the files are being chosen, and comes off even when that fails.
        try {
          const found = await sendInput("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(FILE_INPUT_MARK)})`, returnByValue: false }) as { result?: { objectId?: string } };
          const objectId = found.result?.objectId;
          if (!objectId) throw new Error("[extkit test] Could not reach the file input.");
          await sendInput("DOM.setFileInputFiles", { objectId, files: paths });
        } finally {
          await evaluate(`document.querySelector(${JSON.stringify(FILE_INPUT_MARK)})?.removeAttribute("data-extkit-target")`).catch(() => {});
        }
      },
      setViewportSize: async (width, height) => {
        // The size is emulated, and an emulation lasts only as long as the connection that set it, so one connection is kept open until the page
        // closes. (Resizing the window would not do: a browser will not make a window smaller than about 500 pixels wide.)
        emulation ??= await retryAttempts(() => WebDriverBiDiClient.connect(pageWsUrl!, 3000));
        await emulation.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
        // The page applies it a moment later: wait until it reports the size, so the next read is not the old one.
        const until = Date.now() + 3000;
        for (;;) {
          const size = await evaluate<string>(() => `${window.innerWidth}x${window.innerHeight}`);
          if (size === `${width}x${height}`) break;
          if (Date.now() > until) throw new Error(`[extkit test] The page still reports ${size} after asking for ${width}x${height}.`);
          await Bun.sleep(25);
        }
      },
      screenshot: async (shot) => {
        const client = await retryAttempts(() => WebDriverBiDiClient.connect(pageWsUrl!, 3000));
        try {
          let clip: { x: number; y: number; width: number; height: number; scale: number } | undefined;
          if (shot?.fullPage) {
            const size = await evaluate<{ w: number; h: number }>(() => ({
              w: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
              h: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
            }));
            clip = { x: 0, y: 0, width: size.w, height: size.h, scale: 1 };
          }
          const res = await client.send<{ data: string }>(
            "Page.captureScreenshot",
            { format: "png", ...(clip ? { clip, captureBeyondViewport: true } : {}) },
            30_000,
          );
          return finishScreenshot(new Uint8Array(Buffer.from(res.data, "base64")), shot?.path);
        } finally {
          client.close();
        }
      },
      close: async () => {
        events.stopEvents();
        emulation?.close();
        void inputClient?.then((c) => c.close(), () => {});
        for (const off of cdpListeners) off();
        void cdpClient?.then((c) => c.close(), () => {});
        if (frontTarget === targetId) frontTarget = undefined;
        await browserClient.send("Target.closeTarget", { targetId }).catch(() => {});
      },
    };

    // The page is handed over once it has loaded. A page that cannot be reached at all is an error here, not a later surprise.
    const loadDeadline = Date.now() + 8000;
    let lastError: unknown;
    let sawInteractive = Date.now();
    for (;;) {
      try {
        const state = await page.evaluate<string>(() => document.readyState);
        if (state === "complete") break;
        if (state === "interactive" && Date.now() - sawInteractive > 1500) break;
        if (state !== "interactive") sawInteractive = Date.now();
      } catch (err) {
        lastError = err;
      }
      if (Date.now() >= loadDeadline) {
        if (lastError) throw new Error(`[extkit test] The page ${url} did not become usable within 8 seconds: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
        break;
      }
      await Bun.sleep(50);
    }

    if (options.colorScheme) await page.setColorScheme(options.colorScheme);
    if (options.reducedMotion) await page.setReducedMotion(options.reducedMotion);
    registerPage(pageIndex, page);
    return page;
  };

  /** The extension's worker targets that can be evaluated in. Stopped workers leave stale targets behind, so there may be several. */
  const workerTargets = async () =>
    (await fetchCdpTargets(debugPort)).filter(
      (t) =>
        (t.type === "service_worker" || t.type === "background_page") &&
        t.webSocketDebuggerUrl &&
        (!launched.extensionId || t.url.includes(launched.extensionId)),
    );

  /** Chrome stops an idle extension worker, and nothing in a test wakes it. Asks Chrome to start it again. */
  const startWorker = async (): Promise<void> => {
    if (!launched.extensionId) return;
    const { targetId } = await browserClient.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    try {
      let wsUrl: string | undefined;
      for (let i = 0; i < 20 && !wsUrl; i++) {
        wsUrl = (await fetchCdpTargets(debugPort)).find((t) => t.id === targetId)?.webSocketDebuggerUrl;
        if (!wsUrl) await Bun.sleep(50);
      }
      if (!wsUrl) return;
      const page = await WebDriverBiDiClient.connect(wsUrl, 3000);
      try {
        await page.send("ServiceWorker.enable", {}, 3000);
        await page.send("ServiceWorker.startWorker", { scopeURL: `chrome-extension://${launched.extensionId}/` }, 3000);
      } finally {
        page.close();
      }
    } catch {
      /* the next attempt reports that there is no worker */
    } finally {
      await browserClient.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  };

  /** The worker target that answered last time, tried first: the stale ones only cost a timeout. */
  let lastGoodWorker: string | undefined;

  const serviceWorker = {
    evaluate: async <T = unknown>(
      fnOrExpr: string | ((...args: never[]) => T),
      ...args: unknown[]
    ): Promise<T> => {
      const deadline = Date.now() + 15_000;
      let woke = false;
      let lastError = "";
      while (Date.now() < deadline) {
        const candidates = (await workerTargets()).sort((a, b) => Number(b.id === lastGoodWorker) - Number(a.id === lastGoodWorker));
        if (candidates.length === 0 && !woke) {
          woke = true;
          await startWorker();
          await Bun.sleep(300);
          continue;
        }
        for (const target of candidates) {
          try {
            const value = await cdpEvaluate(target.webSocketDebuggerUrl!, fnOrExpr, args, 2500, false, false);
            lastGoodWorker = target.id;
            return value;
          } catch (err) {
            if (err instanceof EvaluatedCodeError) {
              lastGoodWorker = target.id;
              throw err;
            }
            lastError = err instanceof Error ? err.message : String(err); // a stale target: try the next one
          }
        }
        if (!woke) {
          woke = true;
          await startWorker();
        }
        await Bun.sleep(200);
      }
      throw new Error(
        `[extkit test] Timed out waiting for extension service worker target${launched.extensionId ? ` (${launched.extensionId})` : ""}.${lastError ? ` Last error: ${lastError}` : ""}`,
      );
    },
  };
  // In Chrome the profile's own download rules name the file as the extension asked, and `saveAs` would wait for a dialog: while a download is awaited the worker and the open pages call it without.
  downloadHooks = {
    before: async () => {
      await serviceWorker.evaluate(SAVE_AS_PATCH).catch(() => {});
      for (const page of openPages.values()) await page.evaluate(SAVE_AS_PATCH).catch(() => {});
    },
    names: async () => {
      const found: string[] = [];
      for (const where of [serviceWorker, ...openPages.values()]) found.push(...(((await where.evaluate(SAVE_AS_NAMES).catch(() => [])) as string[]) ?? []));
      return found;
    },
    after: async () => {
      await serviceWorker.evaluate(SAVE_AS_RESTORE).catch(() => {});
      for (const page of openPages.values()) await page.evaluate(SAVE_AS_RESTORE).catch(() => {});
    },
  };

  return {
    browser: build.browser,
    outDir: build.outDir,
    extensionId: launched.extensionId,
    debugPort,
    browserPid: launched.pid,
    downloadDir,
    waitForDownload,
    ...traceApi,
    ...initApi,
    openPage,
    waitForPage: async (action, pageOptions) => {
      const tabs = async () => (await fetchCdpTargets(debugPort)).filter((t) => t.type === "page");
      const before = new Set((await tabs()).map((t) => t.id));
      await action();
      const found = await waitForNewTab(async () => (await tabs()).filter((t) => !before.has(t.id)).map((t) => ({ id: t.id, url: t.url })), pageOptions);
      return adoptPage(found.id, found.url, newPageIndex(found.url));
    },
    pages: async () => (await fetchCdpTargets(debugPort)).filter((t) => t.type === "page" && !t.url.endsWith(TEST_BRIDGE_PAGE)).map((t) => ({ url: t.url })),
    waitForContentScript,
    serviceWorker,
    stopBackground: async () => {
      if (!debugPort || !launched.extensionId) throw new Error("[extkit test] The extension is not running, so there is no background to stop.");
      lastGoodWorker = undefined;
      const result = await killChromeServiceWorker(debugPort, launched.extensionId);
      // No worker to stop is the state the call is after (it is asleep already); a worker that did not go away is the failure.
      if (!result.killed && result.targetId !== undefined) throw new Error("[extkit test] Chrome did not stop the extension's service worker.");
    },
    killServiceWorker: async () => {
      if (targetBrowser === "firefox") {
        throw new Error("[extkit test] killServiceWorker() is for Chromium's service worker. In Firefox, use stopBackground().");
      }
      if (!debugPort || !launched.extensionId) return { killed: false };
      lastGoodWorker = undefined;
      return killChromeServiceWorker(debugPort, launched.extensionId);
    },
    route,
    unrouteAll,
    ...helpersFor(bridgeFor(openPage)),
    close: async () => {
      for (const fn of openCleanups) await fn();
      launched.kill();
      virtualDisplay?.stop();
      await dropProfile();
    },
  };
}
