// `extkit preview --fake-api`: pages of a production build served over plain HTTP have no `chrome` or `browser` object. This
// adds a stand-in to every HTML page so a popup, an options page or a side panel can be opened, looked at and clicked through
// in any browser tab: storage (with the real quotas), messaging between the open pages, `i18n`, `alarms`, `action`,
// `permissions`, `tabs`, `windows`, menus, notifications and more. Everything else is reported once in the console and
// answers `undefined`, and `window.__extkitPreview` shows what the page called and what state it left behind.
//
// What it is not: there is no background script, no content scripts and no real permission checks. It is for looking at and
// trying out the UI, not for testing the extension (use `launchTestExtension` for that).
//
// The stand-in itself is `previewApiMain` below, written as ordinary typed code and sent to the page as text, so it must not
// use anything from outside its own body.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { previewApiMain, type PreviewApiOptions, type PreviewEnv, type StorageLike } from "../testing/fake-extension";

export { previewApiMain, type PreviewApiOptions, type PreviewEnv };

type MessageTable = PreviewApiOptions["locales"][string];

export const PREVIEW_API_PATH = "/__extkit_preview/api.js";
/** Where `--background` serves the page that runs the manifest's background script (unless the manifest has a background page of its own). */
export const BACKGROUND_PAGE_PATH = "/__extkit_preview/background.html";

const SEED_AREAS = ["local", "sync", "session", "managed"] as const;

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readObjectFile(path: string, what: string): Record<string, unknown> {
  const parsed = readJson(path) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path} must hold a JSON object (${what}).`);
  return parsed as Record<string, unknown>;
}

/**
 * Reads what the stand-in needs from the build folder: the manifest, every language of `_locales` and, when given, a file
 * with the storage the pages start with (`{ "local": { ... }, "sync": { ... } }`) and a file of canned answers for messages
 * (`{ "getUser": { "name": "Ada" }, "*": null }`).
 */
export function loadPreviewOptions(
  outDir: string,
  options: { storageFile?: string | undefined; locale?: string | undefined; messagesFile?: string | undefined; background?: boolean | undefined } = {},
): PreviewApiOptions {
  const manifestPath = join(outDir, "manifest.json");
  const rawManifest = existsSync(manifestPath) ? (readJson(manifestPath) as Record<string, unknown>) : {};

  const locales: PreviewApiOptions["locales"] = {};
  const localesDir = join(outDir, "_locales");
  if (existsSync(localesDir)) {
    for (const code of readdirSync(localesDir)) {
      const file = join(localesDir, code, "messages.json");
      if (!existsSync(file)) continue;
      try {
        locales[code] = readJson(file) as MessageTable;
      } catch (err) {
        throw new Error(`${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
    }
  }
  const defaultLocale = typeof rawManifest.default_locale === "string" ? rawManifest.default_locale : (Object.keys(locales)[0] ?? "en");
  const locale = options.locale ?? defaultLocale;
  if (options.locale && !locales[options.locale] && Object.keys(locales).length > 0) {
    throw new Error(`--locale ${options.locale}: this build has no _locales/${options.locale}/messages.json (it has: ${Object.keys(locales).sort().join(", ")}).`);
  }

  // Like the browser, getManifest() gives the name and description in the language shown, not as __MSG_name__.
  const shown = { ...(locales[defaultLocale] ?? {}), ...(locales[locale] ?? {}) };
  const localize = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(/__MSG_([A-Za-z0-9_@]+)__/g, (whole, key: string) => {
        const found = Object.entries(shown).find(([name]) => name.toLowerCase() === key.toLowerCase());
        return found?.[1].message ?? whole;
      });
    }
    if (Array.isArray(value)) return value.map(localize);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, localize(v)]));
    return value;
  };

  let seed: PreviewApiOptions["seed"] = {};
  if (options.storageFile) {
    const parsed = readObjectFile(options.storageFile, "with the storage areas as keys");
    for (const [area, items] of Object.entries(parsed)) {
      if (!(SEED_AREAS as readonly string[]).includes(area) || !items || typeof items !== "object" || Array.isArray(items)) {
        throw new Error(`${options.storageFile}: "${area}" is not a storage area with an object of items. Use "local", "sync", "session" or "managed".`);
      }
    }
    seed = parsed as PreviewApiOptions["seed"];
  }
  const messageMocks = options.messagesFile ? readObjectFile(options.messagesFile, 'canned answers by message type, for example { "getUser": { "name": "Ada" } }') : {};

  let background: PreviewApiOptions["background"];
  if (options.background) {
    const declared = rawManifest.background as { service_worker?: string; scripts?: string[]; page?: string } | undefined;
    if (!declared || (!declared.service_worker && !declared.scripts?.length && !declared.page)) {
      throw new Error("--background: the manifest has no background script to run.");
    }
    background = { pagePath: declared.page ? "/" + declared.page.replace(/^\/+/, "") : BACKGROUND_PAGE_PATH };
  }
  return { manifest: localize(rawManifest) as Record<string, unknown>, locales, defaultLocale, locale, seed, messageMocks, ...(background ? { background } : {}) };
}

/**
 * The page `--background` runs the background script in. Service worker globals the script may touch are given harmless
 * stand-ins, errors are shown in the console of the page that hosts it, and the `install` and `activate` events a service
 * worker gets are sent once the script has loaded.
 */
export function backgroundPageHtml(manifest: Record<string, unknown>): string {
  const bg = (manifest.background ?? {}) as { service_worker?: string; scripts?: string[]; type?: string };
  const scripts = bg.service_worker ? [bg.service_worker] : (bg.scripts ?? []);
  const type = bg.type === "module" ? ' type="module"' : "";
  const tags = scripts.map((s) => `<script${type} src="/${s.replace(/^\/+/, "")}"></script>`).join("\n");
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>extkit preview: background</title></head>
<body>
<script>
// What a service worker script may reach for.
self.skipWaiting = () => Promise.resolve();
self.clients = { claim: () => Promise.resolve(), matchAll: () => Promise.resolve([]), get: () => Promise.resolve(undefined), openWindow: () => Promise.resolve(null) };
self.registration = { scope: location.origin + "/" };
self.importScripts = () => { throw new Error("importScripts is not available in extkit preview --background. Bundle the script into one file."); };
const show = (what, e) => { try { parent.console.error("[extkit preview background]", what, e); } catch { console.error(what, e); } };
addEventListener("error", (e) => show(e.message + " (" + e.filename + ":" + e.lineno + ")", e.error));
addEventListener("unhandledrejection", (e) => show("unhandled rejection", e.reason));
addEventListener("load", () => {
  for (const type of ["install", "activate"]) {
    const event = new Event(type);
    event.waitUntil = () => {};
    try { dispatchEvent(event); } catch (e) { show(type + " handler", e); }
  }
});
</script>
${tags}
</body>
</html>
`;
}

/** Puts the stand-in's script tag at the start of the page, so it runs before the page's own scripts. */
export function injectPreviewApi(html: string): string {
  const tag = `<script src="${PREVIEW_API_PATH}"></script>`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype[0].length) + tag + html.slice(doctype[0].length);
  return tag + html;
}

/** Hands the page itself to `previewApiMain`. Runs in the page. */
export function previewBrowserEnv(): PreviewEnv {
  const w = globalThis as unknown as Record<string, unknown> & {
    location: PreviewEnv["location"];
    localStorage: StorageLike;
    sessionStorage: StorageLike;
    addEventListener: PreviewEnv["addEventListener"];
    document: PreviewEnv["document"];
    open: PreviewEnv["open"];
    close: PreviewEnv["close"];
    navigator: PreviewEnv["navigator"];
    BroadcastChannel?: PreviewEnv["BroadcastChannel"];
  };
  return {
    location: w.location,
    localStorage: w.localStorage,
    sessionStorage: w.sessionStorage,
    addEventListener: (type, fn) => w.addEventListener(type, fn as never),
    hostBackground: (url) => {
      // One page at a time keeps the background running: whoever holds this lock. When it closes, the next waiting page gets it.
      const locks = (w.navigator as unknown as { locks?: { request(name: string, callback: () => Promise<void>): Promise<unknown> } } | undefined)?.locks;
      if (!locks) return undefined;
      interface Frame { hidden: boolean; name: string; src: string; contentWindow: unknown; setAttribute(name: string, value: string): void }
      interface Doc { body?: { appendChild(node: unknown): void }; documentElement: { appendChild(node: unknown): void }; createElement(tag: string): Frame; addEventListener(type: string, fn: () => void): void }
      const doc = w.document as unknown as Doc;
      const host: { frame?: Frame } = {};
      const start = () => {
        const frame = doc.createElement("iframe");
        frame.hidden = true;
        frame.name = "extkit-preview-background";
        frame.setAttribute("aria-hidden", "true");
        frame.src = url;
        (doc.body ?? doc.documentElement).appendChild(frame);
        host.frame = frame;
      };
      locks
        .request("extkit-preview-background", () => {
          if (doc.body) start();
          else doc.addEventListener("DOMContentLoaded", start);
          return new Promise<void>(() => {});
        })
        .catch(() => {});
      return { window: () => host.frame?.contentWindow };
    },
    loadScript: (url) => {
      interface Script { src: string; onload: (() => void) | null; onerror: (() => void) | null }
      interface Doc { head?: { appendChild(node: unknown): void }; documentElement: { appendChild(node: unknown): void }; createElement(tag: string): Script }
      const doc = w.document as unknown as Doc;
      return new Promise<void>((resolve, reject) => {
        const script = doc.createElement("script");
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("Could not load the script " + url));
        script.src = url;
        (doc.head ?? doc.documentElement).appendChild(script);
      });
    },
    BroadcastChannel: w.BroadcastChannel,
    document: w.document,
    navigator: w.navigator,
    open: (url, target) => w.open(url, target),
    close: () => w.close(),
    console: w.console as unknown as PreviewEnv["console"],
    setTimeout: (fn, ms) => (w.setTimeout as (f: () => void, m: number) => unknown)(fn, ms),
    clearTimeout: (id) => (w.clearTimeout as (i: unknown) => void)(id),
    setInterval: (fn, ms) => (w.setInterval as (f: () => void, m: number) => unknown)(fn, ms),
    clearInterval: (id) => (w.clearInterval as (i: unknown) => void)(id),
    define: (name, value) => {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    },
  };
}

/** The script served at `PREVIEW_API_PATH`: the stand-in's code with the options written into it. */
export function previewApiScript(options: PreviewApiOptions): string {
  const json = JSON.stringify(options).replace(/</g, "\\u003c");
  return `(${previewApiMain.toString()})(${json}, (${previewBrowserEnv.toString()})());\n`;
}
