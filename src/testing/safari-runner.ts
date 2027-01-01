// `launchTestExtension({ browser: "safari" })`: the handle of a test, over Safari's WebDriver. The pages of the extension's tests are windows (tabs) of the automation
// session; what runs in them is the page actions, the real mouse and keyboard, navigation, events and screenshots that `safari.page` has, and the parts of the handle that
// need a browser protocol (routes, storage, init scripts, the service worker, downloads, a fake clock, raw CDP) say that Safari does not have them. Safari cannot be
// given access to a website without a person, so `waitForContentScript` prints what to do and waits, or stops with it on a machine nobody watches.
import { accessInstructions, launchSafariExtension, type SafariExtension } from "../safari";
import { createSafariPage, type SafariRequest } from "../safari-page";
import { createPageEvents } from "./page-events";
import { sleep } from "./sleep";
import type { LaunchTestExtensionOptions, TestExtensionHandle, TestExtensionPage } from "./runner";
import { resolve } from "node:path";

const WHY = "Safari offers no protocol for it (its WebDriver BiDi does not answer)";

/** An operation that cannot be done in Safari: it rejects, naming what and why. */
const unavailable = (what: string, why = WHY) => async (): Promise<never> => {
  throw new Error(`[extkit test] ${what} is not available in Safari: ${why}.`);
};

/** An object whose every member is unavailable: `ext.storage`, `ext.permissions`, `page.cdp`... */
const unavailableObject = <T>(what: string, why?: string): T => {
  // Every member, and every member of a member (`storage.local.get`), is a function that rejects; calling the object itself rejects too.
  const deep = (name: string): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => (typeof key === "string" && key !== "then" ? deep(`${name}.${key}`) : undefined),
      apply: () => unavailable(name, why)(),
    });
  return deep(what) as T;
};

/** Windows of the session: one is current, and a call for another window switches first. Calls are run one at a time, so two pages cannot switch under each other. */
function windowsOf(webdriver: SafariRequest) {
  let current: string | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(handle: string, work: () => Promise<T>): Promise<T> => {
    const next = queue.then(async () => {
      if (current !== handle) {
        await webdriver("POST", "/window", { handle });
        current = handle;
      }
      return work();
    });
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    run,
    forget: () => {
      current = undefined;
    },
    handles: () => webdriver("GET", "/window/handles") as Promise<string[]>,
    current: async () => {
      current = (await webdriver("GET", "/window")) as string;
      return current;
    },
    open: async () => {
      const made = (await webdriver("POST", "/window/new", { type: "tab" })) as { handle: string };
      current = undefined;
      return made.handle;
    },
  };
}

export async function launchSafariTestExtension(options: LaunchTestExtensionOptions, rootDir: string): Promise<TestExtensionHandle> {
  if (options.headless === true) throw new Error("[extkit test] Safari has no headless mode: it opens an automation window.");
  const safariOptions = options.safari ?? {};
  const safari: SafariExtension = await launchSafariExtension({
    rootDir,
    ...(options.outDir !== undefined ? { outDir: resolve(rootDir, options.outDir) } : {}),
    technologyPreview: safariOptions.technologyPreview,
    safaridriverPath: safariOptions.safaridriverPath,
    attended: safariOptions.attended,
    say: safariOptions.say,
    extkitCommand: safariOptions.extkitCommand,
  });
  const say = safariOptions.say ?? ((text: string) => console.log(text));
  const attended = safariOptions.attended ?? Boolean(process.stdin.isTTY);
  const windows = windowsOf(safari.webdriver);
  const pages = new Map<string, TestExtensionPage>();
  const stops: Array<() => void> = [];
  let firstWindow: string | undefined;
  let instructed = false;

  const resolveUrl = (urlOrPage: string): string => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(urlOrPage)) return urlOrPage;
    throw new Error(`[extkit test] Safari gives the extension a new address in every session, so "${urlOrPage}" is not an address here: give a full one (https://..., http://127.0.0.1:...).`);
  };

  /** A page of the test for a window of the session. */
  const pageFor = async (handle: string, url: string): Promise<TestExtensionPage> => {
    const request: SafariRequest = (method, path, body, timeoutMs) => windows.run(handle, () => safari.webdriver(method, path, body, timeoutMs));
    const base = createSafariPage(request);
    const events = createPageEvents(base.evaluate as never);
    const { stopEvents, ...onlyOn } = events;
    stops.push(stopEvents);
    const page: TestExtensionPage = {
      ...base,
      ...onlyOn,
      url,
      evaluateWithUserGesture: unavailable("evaluateWithUserGesture", "a script cannot be run as if the user had clicked") as never,
      waitForContentScript: (marker, timeoutMs) => waitForContentScript(page, marker, timeoutMs),
      cdp: unavailableObject("page.cdp", "it is Chrome's DevTools protocol"),
      bringToFront: async () => {
        await request("GET", "/url"); // any call for this page switches the session to its window
        for (const until = Date.now() + 3000; (await base.evaluate<string>("document.visibilityState")) !== "visible"; await sleep(50)) {
          if (Date.now() > until) throw new Error("[extkit test] bringToFront: the page still says it is hidden (document.visibilityState) after 3000 ms.");
        }
      },
      clock: unavailableObject("page.clock", "the fake clock is installed before the page's own scripts, and Safari cannot run a script that early"),
      setColorScheme: unavailable("setColorScheme"),
      setReducedMotion: unavailable("setReducedMotion"),
      setForcedColors: unavailable("setForcedColors"),
      setInputFiles: unavailable("setInputFiles", "it has not been built for Safari yet"),
      setViewportSize: unavailable("setViewportSize", "WebDriver sets the size of the window, not of the page, and it has not been built for Safari yet"),
      close: async () => {
        stopEvents();
        pages.delete(handle);
        await windows.run(handle, async () => {
          await safari.webdriver("DELETE", "/window").catch(() => undefined);
        });
        windows.forget();
      },
    };
    pages.set(handle, page);
    return page;
  };

  /** The content script of the extension is on the page. In Safari it is also where the missing access shows: it waits for the person, or stops with what to do. */
  async function waitForContentScript(page: TestExtensionPage, marker?: string, timeoutMs = 5000): Promise<boolean> {
    const present = () =>
      page
        .evaluate((m?: string) => {
          if (m) return Boolean(document.querySelector(m) || (globalThis as Record<string, unknown>)[m]);
          const hosts = (globalThis as Record<string, unknown>).__extkitShadowHosts as { size?: number } | undefined;
          return Boolean((hosts && typeof hosts.size === "number" && hosts.size > 0) || document.documentElement?.dataset?.extkitLoaded);
        }, marker)
        .catch(() => false);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await present()) return true;
      await sleep(100);
    }
    const address = await page.currentUrl().catch(() => page.url);
    const text = accessInstructions(address);
    if (!attended) throw new Error(`[extkit test] The content script${marker ? ` (${marker})` : ""} did not appear within ${timeoutMs} ms, and nobody is at the machine to allow the extension on ${address}.\n${text}`);
    if (!instructed) {
      instructed = true;
      say(text);
    }
    const limit = safariOptions.accessTimeoutMs ?? 180_000;
    for (let polls = 1; Date.now() - started < limit; polls++) {
      await sleep(1000);
      if (await present()) {
        say("extkit: the extension is working on the page. Carrying on.\n");
        return true;
      }
      // A permission given after the page loaded applies to the next load only.
      if (polls % 5 === 0) await page.reload().catch(() => undefined);
    }
    throw new Error(`[extkit test] The content script${marker ? ` (${marker})` : ""} still did not appear after ${Math.round(limit / 1000)} seconds: the extension has no access to ${address}.\n${text}`);
  }

  const openPage: TestExtensionHandle["openPage"] = async (urlOrPage) => {
    const url = resolveUrl(urlOrPage);
    let handle: string;
    if (firstWindow === undefined) {
      firstWindow = await windows.current();
      handle = firstWindow;
    } else handle = await windows.open();
    await windows.run(handle, () => safari.webdriver("POST", "/url", { url }));
    return pageFor(handle, url);
  };

  const ext: TestExtensionHandle = {
    browser: "safari",
    outDir: safari.outDir,
    extensionId: safari.extensionId,
    safari,
    openPage,
    waitForPage: async (action, waitOptions) => {
      const before = new Set(await windows.handles());
      await action();
      const timeoutMs = waitOptions?.timeoutMs ?? 10_000;
      const deadline = Date.now() + timeoutMs;
      const seen: string[] = [];
      while (Date.now() < deadline) {
        for (const handle of await windows.handles()) {
          if (before.has(handle) || pages.has(handle)) continue;
          const state = await windows.run(handle, async () => ({ url: (await safari.webdriver("GET", "/url")) as string, ready: (await safari.webdriver("POST", "/execute/sync", { script: "return document.readyState", args: [] })) as string }));
          const wanted = waitOptions?.url;
          const matches = wanted === undefined || (typeof wanted === "string" ? state.url.includes(wanted) : wanted.test(state.url));
          if (!matches) {
            seen.push(state.url);
            continue;
          }
          if (state.ready === "complete" && state.url !== "about:blank") return pageFor(handle, state.url);
        }
        await sleep(100);
      }
      throw new Error(`[extkit test] waitForPage: the action did not open a page${seen.length ? ` that matches (it opened: ${[...new Set(seen)].join(", ")})` : ""} within ${timeoutMs} ms.`);
    },
    pages: async () => {
      const out: Array<{ url: string }> = [];
      for (const handle of await windows.handles()) out.push({ url: await windows.run(handle, () => safari.webdriver("GET", "/url") as Promise<string>) });
      return out;
    },
    waitForContentScript: (page, marker, timeoutMs) => waitForContentScript(page, marker, timeoutMs),
    serviceWorker: unavailableObject("serviceWorker", "the extension's background is not reachable from a test"),
    saveTrace: unavailable("saveTrace", "a trace needs the protocol's console and network records"),
    withTrace: async (_name, fn) => fn(),
    addInitScript: unavailable("addInitScript"),
    installClock: unavailable("installClock", "the fake clock is installed before the page's own scripts, and Safari cannot run a script that early"),
    clearInitScripts: async () => undefined,
    downloadDir: "",
    waitForDownload: unavailable("waitForDownload"),
    stopBackground: unavailable("stopBackground"),
    route: unavailable("route"),
    unrouteAll: async () => undefined,
    storage: unavailableObject("storage"),
    permissions: unavailableObject("permissions"),
    clipboard: unavailableObject("clipboard"),
    close: async () => {
      for (const stop of stops) stop();
      await safari.close();
    },
  };
  return ext;
}
