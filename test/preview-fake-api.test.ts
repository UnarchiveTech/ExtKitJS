// `extkit preview --fake-api`: the stand-in `chrome` that a preview page gets. `previewApiMain` runs here against stand-ins for
// the page (localStorage, location, a channel between pages, timers); the real-Chrome run is test/e2e/preview-fake-api.e2e.test.ts.
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BACKGROUND_PAGE_PATH,
  PREVIEW_API_PATH,
  backgroundPageHtml,
  injectPreviewApi,
  loadPreviewOptions,
  previewApiMain,
  previewApiScript,
  previewBrowserEnv,
  type PreviewApiOptions,
  type PreviewEnv,
} from "../src/dev/preview-api";

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function build(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-preview-api-"));
  roots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

const OPTIONS: PreviewApiOptions = {
  manifest: {
    name: "App",
    version: "1.0.0",
    permissions: ["storage"],
    optional_permissions: ["tabs"],
    host_permissions: ["https://a.test/*"],
    optional_host_permissions: ["https://b.test/*"],
    options_ui: { page: "options/index.html" },
    action: { default_title: "Open it", default_popup: "popup/index.html" },
    commands: { run: { description: "Run it", suggested_key: { default: "Ctrl+Shift+Y" } } },
  },
  locales: {
    en: { hello: { message: "Hello $1" }, count: { message: "$N$ items", placeholders: { n: { content: "$1" } } }, dollars: { message: "cost $$5" }, only_en: { message: "English only" } },
    de: { hello: { message: "Hallo $1" } },
    pt_BR: { hello: { message: "Olá $1" } },
    ar: { hello: { message: "مرحبا" } },
  },
  defaultLocale: "en",
  locale: "de",
  seed: { local: { theme: "dark", n: 1 }, managed: { policy: "locked" } },
  messageMocks: {},
};

/** The pages' shared browser storage and channel, so several stand-in pages can be opened side by side. */
function world() {
  const local = new Map<string, string>();
  const channels = new Set<{ onmessage: ((e: { data: unknown }) => void) | null }>();
  const timers = { next: 1, pending: new Map<number, { fn: () => void; ms: number; every: boolean }>() };
  const asStorage = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
  const storageListeners = new Set<(page: object, key: string, oldValue: string | null, newValue: string | null) => void>();

  function page(
    options: PreviewApiOptions = OPTIONS,
    search = "",
    extra: { pathname?: string; host?: (url: string) => { window(): unknown } | undefined; loadScript?: (url: string) => Promise<void> } = {},
  ) {
    const session = new Map<string, string>();
    const logs = { warn: [] as string[], info: [] as string[], error: [] as unknown[] };
    const opened: string[] = [];
    const navigated: string[] = [];
    const defined: Record<string, unknown> = {};
    const handlers: Record<string, Array<(e: { key?: string | null; oldValue?: string | null; newValue?: string | null }) => void>> = {};
    const self = {};
    let reloads = 0;
    let closed = 0;
    const mine = asStorage(local);
    // A write by any page reaches the others as a storage event, as in the browser (not the page that wrote).
    const tell = (writer: object, key: string, oldValue: string | null, newValue: string | null) => {
      if (writer === self) return;
      for (const fn of handlers.storage ?? []) fn({ key, oldValue, newValue });
    };
    storageListeners.add(tell);
    const sharedLocal = {
      getItem: mine.getItem,
      setItem: (k: string, v: string) => {
        const old = mine.getItem(k);
        mine.setItem(k, v);
        for (const fn of storageListeners) fn(self, k, old, v);
      },
    };
    class FakeChannel {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      constructor() {
        channels.add(this);
      }
      postMessage(data: unknown) {
        const copy = structuredClone(data);
        for (const other of channels) if (other !== this) queueMicrotask(() => other.onmessage?.({ data: copy }));
      }
    }
    const env: PreviewEnv = {
      location: { origin: "http://127.0.0.1:1234", href: "http://127.0.0.1:1234/popup/index.html", search, pathname: extra.pathname ?? "/popup/index.html", reload: () => void reloads++, assign: (u) => void navigated.push(u) },
      localStorage: sharedLocal,
      sessionStorage: asStorage(session),
      addEventListener: (type, fn) => void (handlers[type] ??= []).push(fn),
      BroadcastChannel: FakeChannel as never,
      document: { title: "Popup" },
      navigator: { platform: "MacIntel" },
      open: (u) => void opened.push(u),
      close: () => void closed++,
      console: { warn: (...a) => void logs.warn.push(a.join(" ")), info: (...a) => void logs.info.push(a.join(" ")), error: (...a) => void logs.error.push(a[0]) },
      setTimeout: (fn, ms) => {
        const id = timers.next++;
        timers.pending.set(id, { fn, ms, every: false });
        return id;
      },
      clearTimeout: (id) => void timers.pending.delete(id as number),
      setInterval: (fn, ms) => {
        const id = timers.next++;
        timers.pending.set(id, { fn, ms, every: true });
        return id;
      },
      clearInterval: (id) => void timers.pending.delete(id as number),
      define: (name, value) => void (defined[name] = value),
      ...(extra.host ? { hostBackground: extra.host } : {}),
      ...(extra.loadScript ? { loadScript: extra.loadScript } : {}),
    };
    previewApiMain(options, env);
    /** Sends the page an event such as "load" or "pagehide". */
    const fire = (type: string) => void (handlers[type] ?? []).forEach((fn) => fn({}));
    return { fire, chrome: defined.chrome as any, browser: defined.browser as any, controls: defined.__extkitPreview as any, logs, opened, navigated, get reloads() { return reloads; }, get closed() { return closed; }, local, session };
  }

  /** Runs the timers that are due: all of those with at most `ms` delay, once. */
  const tick = async (ms: number) => {
    for (const [id, t] of [...timers.pending]) {
      if (t.ms <= ms) {
        if (!t.every) timers.pending.delete(id);
        t.fn();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { page, tick, timers };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

// --- storage -------------------------------------------------------------------------------------------------------------

test("storage: get with keys, a list, defaults and edge inputs", async () => {
  const { chrome } = world().page();
  expect(await chrome.storage.local.get()).toEqual({ theme: "dark", n: 1 });
  expect(await chrome.storage.local.get(null)).toEqual({ theme: "dark", n: 1 });
  expect(await chrome.storage.local.get("theme")).toEqual({ theme: "dark" });
  expect(await chrome.storage.local.get([])).toEqual({});
  expect(await chrome.storage.local.get({})).toEqual({});
  expect(await chrome.storage.local.get(["theme", "nope"])).toEqual({ theme: "dark" });
  expect(await chrome.storage.local.get({ theme: "x", other: 3, undef: undefined })).toEqual({ theme: "dark", other: 3 });
  await expect(chrome.storage.local.get(5)).rejects.toThrow("Error in invocation");
  await expect(chrome.storage.local.get([1])).rejects.toThrow("keys must be strings");
});

test("storage: set, remove and clear; values are copied; undefined values are dropped", async () => {
  const { chrome } = world().page();
  const item = { a: 1 };
  await chrome.storage.local.set({ item, gone: undefined, list: [1, 2] });
  item.a = 99;
  expect(await chrome.storage.local.get(["item", "gone", "list"])).toEqual({ item: { a: 1 }, list: [1, 2] });
  await chrome.storage.local.remove(["item", "list"]);
  await chrome.storage.local.remove("never-there");
  expect(await chrome.storage.local.get()).toEqual({ theme: "dark", n: 1 });
  await chrome.storage.local.clear();
  expect(await chrome.storage.local.get()).toEqual({});
  expect(await chrome.storage.sync.get()).toEqual({}); // the areas are separate
  await expect(chrome.storage.local.set(null)).rejects.toThrow("takes an object");
  await expect(chrome.storage.local.set([1])).rejects.toThrow("takes an object");
  await expect(chrome.storage.local.remove()).rejects.toThrow("needs a key");
});

test("storage: callbacks work, and an error reaches the callback through runtime.lastError", async () => {
  const { chrome } = world().page();
  expect(await new Promise((resolve) => chrome.storage.local.get("theme", resolve))).toEqual({ theme: "dark" });
  let message = "";
  await new Promise<void>((resolve) =>
    chrome.storage.managed.set({ a: 1 }, () => {
      message = chrome.runtime.lastError?.message ?? "";
      resolve();
    }),
  );
  expect(message).toBe("This is a read-only store.");
  await settle();
  expect(chrome.runtime.lastError).toBeUndefined();
});

test("storage: getKeys and getBytesInUse", async () => {
  const { chrome } = world().page();
  expect(await chrome.storage.local.getKeys()).toEqual(["theme", "n"]);
  expect(await chrome.storage.local.getBytesInUse("theme")).toBe("theme".length + '"dark"'.length);
  expect(await chrome.storage.local.getBytesInUse(["theme", "n", "nope"])).toBe("theme".length + 6 + "n".length + 1);
  expect(await chrome.storage.local.getBytesInUse()).toBe("theme".length + 6 + "n".length + 1);
});

test("storage: sync has the real quotas, local and session are large, managed is read-only and seeded", async () => {
  const { chrome } = world().page();
  expect(chrome.storage.sync.QUOTA_BYTES).toBe(102400);
  expect(chrome.storage.sync.QUOTA_BYTES_PER_ITEM).toBe(8192);
  expect(chrome.storage.sync.MAX_ITEMS).toBe(512);
  await expect(chrome.storage.sync.set({ big: "x".repeat(9000) })).rejects.toThrow("QUOTA_BYTES_PER_ITEM");
  await chrome.storage.sync.set({ ok: "x".repeat(8000) });
  expect(await chrome.storage.sync.get("ok")).toEqual({ ok: "x".repeat(8000) });
  const many: Record<string, number> = {};
  for (let i = 0; i < 513; i++) many[`k${i}`] = 1;
  await expect(chrome.storage.sync.set(many)).rejects.toThrow("MAX_ITEMS");
  const total: Record<string, string> = {};
  for (let i = 0; i < 14; i++) total[`t${i}`] = "y".repeat(8000);
  await expect(chrome.storage.sync.set(total)).rejects.toThrow("QUOTA_BYTES quota exceeded");
  await chrome.storage.local.set({ large: "z".repeat(9000) }); // no per-item limit in local
  expect(await chrome.storage.managed.get()).toEqual({ policy: "locked" });
  await expect(chrome.storage.managed.clear()).rejects.toThrow("read-only");
  await expect(chrome.storage.managed.remove("policy")).rejects.toThrow("read-only");
});

test("storage: session is separate from local and kept in sessionStorage", async () => {
  const w = world();
  const { chrome, session, local } = w.page();
  await chrome.storage.session.set({ temp: 1 });
  expect(await chrome.storage.session.get()).toEqual({ temp: 1 });
  expect(JSON.parse(session.get("extkit-preview:session")!)).toEqual({ temp: 1 });
  expect(JSON.parse(local.get("extkit-preview:local")!)).toEqual({ theme: "dark", n: 1 });
});

test("storage.onChanged: old and new values, per area and for the whole API; no event when nothing changed", async () => {
  const { chrome } = world().page();
  const seen: unknown[] = [];
  chrome.storage.onChanged.addListener((changes: unknown, area: string) => seen.push([changes, area]));
  const areaSeen: unknown[] = [];
  chrome.storage.local.onChanged.addListener((changes: unknown) => areaSeen.push(changes));
  await chrome.storage.local.set({ theme: "light", fresh: 1 });
  await chrome.storage.local.set({ theme: "light" });
  await chrome.storage.local.remove("fresh");
  await chrome.storage.local.clear();
  expect(seen).toEqual([
    [{ theme: { oldValue: "dark", newValue: "light" }, fresh: { newValue: 1 } }, "local"],
    [{ fresh: { oldValue: 1 } }, "local"],
    [{ theme: { oldValue: "light" }, n: { oldValue: 1 } }, "local"],
  ]);
  expect(areaSeen).toHaveLength(3);
});

test("storage: a write in one page reaches another open page as onChanged, and data stays between loads", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  const seen: unknown[] = [];
  popup.chrome.storage.onChanged.addListener((changes: unknown, area: string) => seen.push([changes, area]));
  await options.chrome.storage.local.set({ theme: "blue" });
  expect(seen).toEqual([[{ theme: { oldValue: "dark", newValue: "blue" } }, "local"]]);
  const reloaded = w.page(); // a new run of the script over the same browser storage
  expect(await reloaded.chrome.storage.local.get("theme")).toEqual({ theme: "blue" });
});

test("?extkit-reset starts from the seed again, and also forgets granted permissions", async () => {
  const w = world();
  const first = w.page();
  await first.chrome.storage.local.set({ theme: "kept" });
  await first.chrome.permissions.request({ permissions: ["tabs"] });
  const reset = w.page(OPTIONS, "?extkit-reset");
  expect(await reset.chrome.storage.local.get()).toEqual({ theme: "dark", n: 1 });
  expect(await reset.chrome.permissions.contains({ permissions: ["tabs"] })).toBe(false);
});

// --- messages ------------------------------------------------------------------------------------------------------------

test("a message reaches listeners in the other open pages, not the sender's own, and the answer comes back", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  const own: unknown[] = [];
  popup.chrome.runtime.onMessage.addListener((m: unknown) => own.push(m));
  options.chrome.runtime.onMessage.addListener((m: { n: number }, sender: { id: string }, send: (v: unknown) => void) => {
    send({ doubled: m.n * 2, from: sender.id });
  });
  const answer = popup.chrome.runtime.sendMessage({ n: 21 });
  await settle();
  await w.tick(60);
  expect(await answer).toEqual({ doubled: 42, from: "extkitpreviewextensionidabcdefghij".slice(0, 32) });
  expect(own).toEqual([]);
});

test("an async listener (returns true) answers later, and a callback gets the answer", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  options.chrome.runtime.onMessage.addListener((_m: unknown, _s: unknown, send: (v: unknown) => void) => {
    setTimeout(() => send("late"), 20);
    return true;
  });
  const viaCallback = new Promise((resolve) => popup.chrome.runtime.sendMessage("ping", resolve));
  await settle();
  await w.tick(60);
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(await viaCallback).toBe("late");
});

test("with no page listening, --messages gives a canned answer by type, with a default, and otherwise undefined with a warning", async () => {
  const w = world();
  const { chrome, logs } = w.page({ ...OPTIONS, messageMocks: { getUser: { name: "Ada" }, ping: "pong", "*": null } });
  const user = chrome.runtime.sendMessage({ type: "getUser" });
  const ping = chrome.runtime.sendMessage("ping");
  const other = chrome.runtime.sendMessage({ action: "whatever" });
  await settle();
  await w.tick(60);
  expect(await user).toEqual({ name: "Ada" });
  expect(await ping).toBe("pong");
  expect(await other).toBeNull();
  const plain = w.page();
  const nothing = plain.chrome.runtime.sendMessage({ type: "getUser" });
  await settle();
  await w.tick(60);
  expect(await nothing).toBeUndefined();
  expect(plain.logs.warn.some((l) => l.includes("runtime.sendMessage"))).toBe(true);
  expect(logs.warn).toEqual([]);
});

test("a listener that never answers gives up after a while with undefined", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  options.chrome.runtime.onMessage.addListener(() => undefined);
  const answer = popup.chrome.runtime.sendMessage({ type: "x" });
  await settle();
  await w.tick(60);
  await w.tick(1500);
  expect(await answer).toBeUndefined();
});

test("sendMessage accepts an extension id first, and removed listeners are not called", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  const fn = (_m: unknown, _s: unknown, send: (v: unknown) => void) => send("gone");
  options.chrome.runtime.onMessage.addListener(fn);
  options.chrome.runtime.onMessage.addListener((m: unknown, _s: unknown, send: (v: unknown) => void) => send(["got", m]));
  options.chrome.runtime.onMessage.removeListener(fn);
  expect(options.chrome.runtime.onMessage.hasListener(fn)).toBe(false);
  const answer = popup.chrome.runtime.sendMessage("abcdefghijklmnopabcdefghijklmnop", { hi: 1 });
  await settle();
  await w.tick(60);
  expect(await answer).toEqual(["got", { hi: 1 }]);
});

// --- runtime, i18n -------------------------------------------------------------------------------------------------------

test("runtime: ids, urls, manifest, platform, and the calls a background would handle", async () => {
  const { chrome, browser, reloads, navigated } = (() => {
    const p = world().page();
    return { ...p, reloads: 0 };
  })();
  expect(browser).toBe(chrome);
  expect(chrome.runtime.id).toHaveLength(32);
  expect(chrome.runtime.getURL("/popup/index.html")).toBe("http://127.0.0.1:1234/popup/index.html");
  expect(chrome.extension.getURL("a.png")).toBe("http://127.0.0.1:1234/a.png");
  expect(chrome.runtime.getManifest().name).toBe("App");
  expect((await chrome.runtime.getPlatformInfo()).os).toBe("mac");
  expect(await chrome.runtime.getBackgroundPage()).toBeNull();
  expect(await chrome.runtime.requestUpdateCheck()).toEqual({ status: "no_update" });
  expect(chrome.identity.getRedirectURL("cb")).toBe(`https://${chrome.runtime.id}.chromiumapp.org/cb`);
  void reloads;
  await chrome.runtime.openOptionsPage();
  expect(navigated).toEqual(["/options/index.html"]);
  const port = chrome.runtime.connect();
  port.onMessage.addListener(() => {});
  port.postMessage("x");
  port.disconnect();
});

test("i18n: substitutions, placeholders, case, language fallback, predefined messages and the language shown", () => {
  const { chrome } = world().page();
  expect(chrome.i18n.getUILanguage()).toBe("de");
  expect(chrome.i18n.getMessage("hello", "Ada")).toBe("Hallo Ada");
  expect(chrome.i18n.getMessage("HELLO", ["Ada"])).toBe("Hallo Ada");
  expect(chrome.i18n.getMessage("count", ["3"])).toBe("3 items"); // only in the default language: falls back to it
  expect(chrome.i18n.getMessage("dollars")).toBe("cost $5");
  expect(chrome.i18n.getMessage("only_en")).toBe("English only");
  expect(chrome.i18n.getMessage("missing")).toBe("");
  expect(chrome.i18n.getMessage(undefined)).toBe("");
  expect(chrome.i18n.getMessage("@@ui_locale")).toBe("de");
  expect(chrome.i18n.getMessage("@@extension_id")).toBe(chrome.runtime.id);
  expect(chrome.i18n.getMessage("@@bidi_dir")).toBe("ltr");
  expect(chrome.i18n.getMessage("@@bidi_start_edge")).toBe("left");
});

test("i18n: ?extkit-locale picks another language at load, pt_BR falls back to pt-style codes, right-to-left languages flip", async () => {
  const w = world();
  expect(w.page(OPTIONS, "?extkit-locale=pt_BR").chrome.i18n.getMessage("hello", "Ana")).toBe("Olá Ana");
  const ar = w.page(OPTIONS, "?extkit-locale=ar").chrome;
  expect(ar.i18n.getMessage("@@bidi_dir")).toBe("rtl");
  expect(ar.i18n.getMessage("@@bidi_end_edge")).toBe("left");
  expect(await ar.i18n.getAcceptLanguages()).toEqual(["ar", "en"]);
  const unknown = w.page(OPTIONS, "?extkit-locale=fr").chrome; // no such language: the default one answers
  expect(unknown.i18n.getMessage("hello", "Zoe")).toBe("Hello Zoe");
  const live = w.page().controls;
  live.setLocale("en");
  expect(live.locale).toBe("en");
});

// --- tabs, windows, action ---------------------------------------------------------------------------------------------

test("tabs and windows: one tab for the page, query filters, create and update open or navigate, remove closes", async () => {
  const { chrome, opened, navigated } = world().page();
  const tab = expect.objectContaining({ id: 1, active: true, url: "http://127.0.0.1:1234/popup/index.html", title: "Popup", windowId: 1 });
  expect(await chrome.tabs.query({ active: true, currentWindow: true })).toEqual([tab]);
  expect(await chrome.tabs.query({ active: false })).toEqual([]);
  expect(await chrome.tabs.query({ url: "http://127.0.0.1:1234/*" })).toEqual([tab]);
  expect(await chrome.tabs.query({ url: "https://other.test/*" })).toEqual([]);
  expect(await chrome.tabs.query({ title: "Pop*" })).toEqual([tab]);
  expect(await chrome.tabs.getCurrent()).toEqual(tab);
  await chrome.tabs.create({ url: "https://example.com/" });
  await chrome.tabs.update({ url: "/other.html" });
  expect(opened).toEqual(["https://example.com/"]);
  expect(navigated).toEqual(["/other.html"]);
  expect((await chrome.windows.getCurrent({ populate: true })).tabs).toHaveLength(1);
  expect(await chrome.windows.getAll()).toHaveLength(1);
  await chrome.windows.create({ url: ["https://a.test/", "https://b.test/"] });
  expect(opened.slice(1)).toEqual(["https://a.test/", "https://b.test/"]);
});

test("action: badge, title, popup and enabled state are kept and readable; browserAction is the same object", async () => {
  const { chrome, controls } = world().page();
  expect(await chrome.action.getTitle({})).toBe("Open it");
  expect(await chrome.action.getPopup({})).toBe("popup/index.html");
  await chrome.action.setBadgeText({ text: "7" });
  await chrome.action.setBadgeBackgroundColor({ color: "#f00" });
  await chrome.action.setTitle({ title: "New" });
  await chrome.action.disable();
  expect(await chrome.action.getBadgeText({})).toBe("7");
  expect(await chrome.action.isEnabled()).toBe(false);
  expect(controls.state.action).toEqual(expect.objectContaining({ badgeText: "7", title: "New", enabled: false, badgeBackgroundColor: "#f00" }));
  expect(chrome.browserAction).toBe(chrome.action);
});

// --- alarms --------------------------------------------------------------------------------------------------------------

test("alarms: create, get, getAll, clear, onAlarm, replace by name, a repeating alarm", async () => {
  const w = world();
  const { chrome } = w.page();
  const fired: string[] = [];
  chrome.alarms.onAlarm.addListener((a: { name: string }) => fired.push(a.name));
  await chrome.alarms.create("once", { delayInMinutes: 0.001 }); // 60 ms
  await chrome.alarms.create("every", { delayInMinutes: 0.001, periodInMinutes: 0.002 });
  expect((await chrome.alarms.get("once")).name).toBe("once");
  expect((await chrome.alarms.getAll()).map((a: { name: string }) => a.name).sort()).toEqual(["every", "once"]);
  expect((await chrome.alarms.get("every")).periodInMinutes).toBe(0.002);
  await w.tick(60);
  expect(fired.sort()).toEqual(["every", "once"]);
  expect(await chrome.alarms.get("once")).toBeUndefined(); // a one-shot alarm is gone after it fired
  await w.tick(120);
  expect(fired.filter((n) => n === "every").length).toBeGreaterThanOrEqual(2);
  expect(await chrome.alarms.clear("every")).toBe(true);
  expect(await chrome.alarms.clear("every")).toBe(false);
  await chrome.alarms.create({ delayInMinutes: 1 }); // no name: ""
  expect((await chrome.alarms.get("")).name).toBe("");
  expect(await chrome.alarms.clearAll()).toBe(true);
  expect(await chrome.alarms.getAll()).toEqual([]);
  await new Promise<void>((resolve) => chrome.alarms.create("cb", { delayInMinutes: 5 }, () => resolve()));
});

// --- permissions ---------------------------------------------------------------------------------------------------------

test("permissions: the manifest's are there, optional ones can be requested and removed, required ones cannot, events fire", async () => {
  const { chrome } = world().page();
  expect(await chrome.permissions.getAll()).toEqual({ permissions: ["storage"], origins: ["https://a.test/*"] });
  expect(await chrome.permissions.contains({ permissions: ["storage"], origins: ["https://a.test/*"] })).toBe(true);
  expect(await chrome.permissions.contains({ permissions: ["tabs"] })).toBe(false);
  const added: unknown[] = [];
  const removed: unknown[] = [];
  chrome.permissions.onAdded.addListener((p: unknown) => added.push(p));
  chrome.permissions.onRemoved.addListener((p: unknown) => removed.push(p));
  expect(await chrome.permissions.request({ permissions: ["tabs"], origins: ["https://b.test/*"] })).toBe(true);
  expect(await chrome.permissions.contains({ permissions: ["tabs"], origins: ["https://b.test/*"] })).toBe(true);
  expect(added).toEqual([{ permissions: ["tabs"], origins: ["https://b.test/*"] }]);
  await chrome.permissions.request({ permissions: ["tabs"] }); // already granted: no second event
  expect(added).toHaveLength(1);
  await expect(chrome.permissions.request({ permissions: ["history"] })).rejects.toThrow("optional_permissions");
  await expect(chrome.permissions.remove({ permissions: ["storage"] })).rejects.toThrow("cannot remove required");
  expect(await chrome.permissions.remove({ permissions: ["tabs"] })).toBe(true);
  expect(removed).toEqual([{ permissions: ["tabs"], origins: [] }]);
  expect(await chrome.permissions.contains({ permissions: ["tabs"] })).toBe(false);
});

test("permissions: <all_urls> covers any origin", async () => {
  const { chrome } = world().page({ ...OPTIONS, manifest: { ...OPTIONS.manifest, host_permissions: ["<all_urls>"] } });
  expect(await chrome.permissions.contains({ origins: ["https://anything.test/*"] })).toBe(true);
});

// --- menus, notifications, commands, management ---------------------------------------------------------------------------

test("context menus, notifications, commands and management answer and keep state", async () => {
  const { chrome, controls, logs } = world().page();
  const id = chrome.contextMenus.create({ id: "m1", title: "Do it", contexts: ["page"] });
  expect(id).toBe("m1");
  chrome.menus.create({ title: "Second" });
  expect(controls.state.menus()).toHaveLength(2);
  await chrome.contextMenus.update("m1", { title: "Renamed" });
  expect(controls.state.menus().find((m: { id: string }) => m.id === "m1").title).toBe("Renamed");
  await chrome.contextMenus.remove("m1");
  await chrome.contextMenus.removeAll();
  expect(controls.state.menus()).toEqual([]);

  expect(await chrome.notifications.create("n1", { type: "basic", title: "Hi", message: "There" })).toBe("n1");
  expect(logs.info[0]).toContain("Hi - There");
  expect(await chrome.notifications.getAll()).toEqual({ n1: true });
  expect(await chrome.notifications.clear("n1")).toBe(true);

  expect(await chrome.commands.getAll()).toEqual([{ name: "run", description: "Run it", shortcut: "Ctrl+Shift+Y" }]);
  expect((await chrome.management.getSelf()).version).toBe("1.0.0");
  expect(await chrome.idle.queryState(60)).toBe("active");
  await chrome.sidePanel.setOptions({ path: "x.html" });
});

// --- everything else, and the controls -------------------------------------------------------------------------------

test("an API that is not simulated is reported once and answers undefined; events accept listeners; nothing throws", async () => {
  const { chrome, logs, controls } = world().page();
  expect(await chrome.tts.speak("hello")).toBeUndefined();
  expect(await chrome.tts.speak("again")).toBeUndefined();
  expect(await new Promise((resolve) => chrome.printing.getPrinters(resolve))).toBeUndefined();
  chrome.webNavigation.onCompleted.addListener(() => {});
  expect(chrome.webNavigation.onCompleted.hasListener(() => {})).toBe(false);
  expect(logs.warn.filter((l) => l.includes("tts.speak"))).toHaveLength(1);
  expect(logs.warn.some((l) => l.includes("printing.getPrinters"))).toBe(true);
  expect(controls.calls.some((c: { api: string }) => c.api === "tts.speak (not simulated)")).toBe(true);
});

test("window.__extkitPreview: the call log, state and storage dump", async () => {
  const { chrome, controls } = world().page();
  await chrome.storage.local.set({ a: 1 });
  await chrome.tabs.query({});
  expect(controls.calls.map((c: { api: string }) => c.api)).toEqual(expect.arrayContaining(["storage.local.set", "tabs.query"]));
  expect(controls.calls.find((c: { api: string }) => c.api === "storage.local.set").args).toEqual([{ a: 1 }]);
  expect(controls.storage.dump("local")).toEqual({ theme: "dark", n: 1, a: 1 });
  expect(controls.options.defaultLocale).toBe("en");
  for (let i = 0; i < 600; i++) await chrome.tabs.query({});
  expect(controls.calls.length).toBeLessThanOrEqual(500); // the log is capped
});

// --- options from the build folder ----------------------------------------------------------------------------------------

test("loadPreviewOptions: every language is read, names in the manifest are in the language shown, the default language is the fallback", async () => {
  const dir = await build({
    "manifest.json": { name: "__MSG_extName__", description: "__MSG_desc__", default_locale: "en", version: "1.0.0" },
    "_locales/en/messages.json": { extName: { message: "Preview App" }, desc: { message: "A description" } },
    "_locales/de/messages.json": { extName: { message: "Vorschau" } },
  });
  const en = loadPreviewOptions(dir);
  expect(en.locale).toBe("en");
  expect(en.defaultLocale).toBe("en");
  expect(en.manifest.name).toBe("Preview App");
  expect(Object.keys(en.locales).sort()).toEqual(["de", "en"]);
  const de = loadPreviewOptions(dir, { locale: "de" });
  expect(de.manifest.name).toBe("Vorschau");
  expect(de.manifest.description).toBe("A description"); // not translated: the default language answers
  expect(() => loadPreviewOptions(dir, { locale: "fr" })).toThrow("no _locales/fr/messages.json (it has: de, en)");
  expect(loadPreviewOptions(await build({ "manifest.json": { name: "Plain", version: "1" } })).locale).toBe("en");
  expect(loadPreviewOptions(await build({ "manifest.json": { name: "Plain", version: "1" } }), { locale: "fr" }).locale).toBe("fr"); // no _locales at all: nothing to check against
});

test("loadPreviewOptions: a broken messages file is named in the error", async () => {
  const dir = await build({ "manifest.json": { name: "A", version: "1" }, "_locales/en/messages.json": "{ not json" });
  expect(() => loadPreviewOptions(dir)).toThrow("messages.json is not valid JSON");
});

test("loadPreviewOptions: the storage and message files are checked", async () => {
  const dir = await build({ "manifest.json": { name: "A", version: "1" } });
  const file = async (content: unknown) => join(await build({ "f.json": content }), "f.json");
  const good = await file({ local: { a: 1 }, sync: {}, managed: { policy: 1 } });
  const wrongArea = await file({ theme: "dark" });
  const notObject = await file([1, 2]);
  const mocks = await file({ getUser: { name: "Ada" }, "*": null });
  expect(loadPreviewOptions(dir, { storageFile: good }).seed).toEqual({ local: { a: 1 }, sync: {}, managed: { policy: 1 } });
  expect(loadPreviewOptions(dir).seed).toEqual({});
  expect(loadPreviewOptions(dir, { messagesFile: mocks }).messageMocks).toEqual({ getUser: { name: "Ada" }, "*": null });
  expect(() => loadPreviewOptions(dir, { storageFile: "/no/such/seed.json" })).toThrow();
  expect(() => loadPreviewOptions(dir, { storageFile: wrongArea })).toThrow('"theme" is not a storage area');
  expect(() => loadPreviewOptions(dir, { storageFile: wrongArea })).toThrow('"managed"');
  expect(() => loadPreviewOptions(dir, { storageFile: notObject })).toThrow("must hold a JSON object");
  expect(() => loadPreviewOptions(dir, { messagesFile: notObject })).toThrow("canned answers");
});

// --- the page --------------------------------------------------------------------------------------------------------------

test("injectPreviewApi puts the script first in <head>, after the doctype without one, and at the top of a fragment", () => {
  const tag = `<script src="${PREVIEW_API_PATH}"></script>`;
  expect(injectPreviewApi(`<!doctype html><html><head><title>x</title></head></html>`)).toBe(`<!doctype html><html><head>${tag}<title>x</title></head></html>`);
  expect(injectPreviewApi(`<html><head lang="en"><meta charset=utf-8>`)).toContain(`<head lang="en">${tag}<meta`);
  expect(injectPreviewApi(`<!DOCTYPE html><body>hi</body>`)).toBe(`<!DOCTYPE html>${tag}<body>hi</body>`);
  expect(injectPreviewApi(`<p>fragment</p>`)).toBe(`${tag}<p>fragment</p>`);
});

test("the script is self-contained: it runs with only the page's own globals, and the options cannot close the script tag", () => {
  const script = previewApiScript({ ...OPTIONS, locales: { en: { evil: { message: "</script><script>alert(1)</script>" } } } });
  expect(script).not.toContain("</script>");
  expect(script).toContain("\\u003c/script>");
  // Runs in a sandbox that has nothing from this test file or from the module: any outside reference would throw here.
  const defined: Record<string, unknown> = {};
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const sandbox: Record<string, unknown> = {
    globalThis: {},
    location: { origin: "http://x", href: "http://x/", search: "", reload() {}, assign() {} },
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null },
    addEventListener() {},
    document: { title: "" },
    navigator: { platform: "" },
    open() {},
    close() {},
    console: { warn() {}, info() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    BroadcastChannel: undefined,
  };
  const sandboxGlobal = sandbox.globalThis as Record<string, unknown>;
  Object.assign(sandboxGlobal, sandbox);
  new Function(...Object.keys(sandbox), "Object", script.replace(/Object\.defineProperty\(globalThis,/g, "Object.defineProperty(globalThis,"))(...Object.values(sandbox), Object);
  void defined;
  expect(typeof (sandboxGlobal as { chrome?: { runtime?: { id?: string } } }).chrome?.runtime?.id).toBe("string");
  expect(typeof (sandboxGlobal as { __extkitPreview?: unknown }).__extkitPreview).toBe("object");
  expect(previewBrowserEnv.toString()).not.toContain("previewApiMain");
});

// --- ports (runtime.connect) ------------------------------------------------------------------------------------------------

test("a port connects two pages, carries messages both ways, and a disconnect reaches the other end", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  const got: unknown[] = [];
  let theirPort: any;
  const disconnected: string[] = [];
  options.chrome.runtime.onConnect.addListener((port: any) => {
    theirPort = port;
    got.push(["connected", port.name, port.sender.id.length]);
    port.onMessage.addListener((m: unknown, p: any) => {
      got.push(["options got", m]);
      p.postMessage({ echo: m });
    });
    port.onDisconnect.addListener(() => disconnected.push("options saw the disconnect"));
  });
  const port = popup.chrome.runtime.connect({ name: "sync" });
  const replies: unknown[] = [];
  port.onMessage.addListener((m: unknown) => replies.push(m));
  port.onDisconnect.addListener(() => disconnected.push("popup saw the disconnect"));
  await settle();
  await w.tick(60);
  port.postMessage({ n: 1 });
  await settle();
  expect(got).toEqual([["connected", "sync", 32], ["options got", { n: 1 }]]);
  expect(replies).toEqual([{ echo: { n: 1 } }]);
  theirPort.disconnect();
  await settle();
  expect(disconnected).toEqual(["popup saw the disconnect"]);
  expect(() => port.postMessage("late")).toThrow("disconnected port");
});

test("connecting with nobody listening disconnects with the browser's message in lastError", async () => {
  const w = world();
  const popup = w.page();
  const port = popup.chrome.runtime.connect();
  let message = "";
  port.onDisconnect.addListener(() => {
    message = popup.chrome.runtime.lastError?.message ?? "";
  });
  await settle();
  await w.tick(60);
  expect(message).toBe("Could not establish connection. Receiving end does not exist.");
  expect(popup.chrome.runtime.lastError).toBeUndefined();
});

test("closing a page ends its ports", async () => {
  const w = world();
  const popup = w.page();
  const options = w.page();
  const closed: string[] = [];
  options.chrome.runtime.onConnect.addListener((port: any) => port.onDisconnect.addListener(() => closed.push("closed")));
  popup.chrome.runtime.connect();
  await settle();
  await w.tick(60);
  popup.fire("pagehide");
  await settle();
  expect(closed).toEqual(["closed"]);
});

// --- the background page (--background) -------------------------------------------------------------------------------------

const WITH_BACKGROUND: PreviewApiOptions = { ...OPTIONS, background: { pagePath: "/__extkit_preview/background.html" } };

test("a page keeps the background running (once), the background page itself does not", () => {
  const w = world();
  const asked: string[] = [];
  const frame = { __extkitPreview: "controls of the background" };
  const popup = w.page(WITH_BACKGROUND, "?extkit-reset", { host: (url) => (asked.push(url), { window: () => frame }) });
  expect(asked).toEqual(["/__extkit_preview/background.html?extkit-reset"]);
  expect(popup.controls.background).toBe("controls of the background");
  const background = w.page(WITH_BACKGROUND, "", { pathname: "/__extkit_preview/background.html", host: (url) => (asked.push(url), undefined) });
  expect(asked).toHaveLength(1);
  expect(background.controls.background).toBeUndefined();
});

test("a page that cannot share the background says so, once", () => {
  const { logs } = world().page(WITH_BACKGROUND);
  expect(logs.warn.filter((l) => l.includes("running the background script"))).toHaveLength(1);
});

test("the background page fires onInstalled the first time, then onStartup, once its scripts have loaded", async () => {
  const w = world();
  const events: string[] = [];
  const start = (reset = false) => {
    const bg = w.page(WITH_BACKGROUND, reset ? "?extkit-reset" : "", { pathname: "/__extkit_preview/background.html" });
    bg.chrome.runtime.onInstalled.addListener((d: { reason: string }) => events.push("installed:" + d.reason));
    bg.chrome.runtime.onStartup.addListener(() => events.push("startup"));
    return bg;
  };
  const first = start();
  expect(events).toEqual([]); // the scripts have not finished loading
  first.fire("load");
  await w.tick(0);
  expect(events).toEqual(["installed:install"]);
  const second = start();
  second.fire("load");
  await w.tick(0);
  expect(events).toEqual(["installed:install", "startup"]);
  const again = start(true); // ?extkit-reset: a fresh install
  again.fire("load");
  await w.tick(0);
  expect(events.at(-1)).toBe("installed:install");
});

test("a message from a page is answered by the background page, and the background can message the pages", async () => {
  const w = world();
  const bg = w.page(WITH_BACKGROUND, "", { pathname: "/__extkit_preview/background.html" });
  bg.chrome.runtime.onMessage.addListener((m: { type: string }, _s: unknown, send: (v: unknown) => void) => {
    if (m.type === "whoami") send({ user: "Ada" });
  });
  const popup = w.page(WITH_BACKGROUND, "", { host: () => ({ window: () => undefined }) });
  const answer = popup.chrome.runtime.sendMessage({ type: "whoami" });
  await settle();
  await w.tick(60);
  expect(await answer).toEqual({ user: "Ada" });
  const heard: unknown[] = [];
  popup.chrome.runtime.onMessage.addListener((m: unknown, _s: unknown, send: (v: unknown) => void) => (heard.push(m), send("popup ack")));
  const reply = bg.chrome.runtime.sendMessage({ type: "render" });
  await settle();
  await w.tick(60);
  expect(await reply).toBe("popup ack");
  expect(heard).toEqual([{ type: "render" }]);
});

test("controls.emit fires an event of the API by its path, and refuses what is not an event", () => {
  const { chrome, controls } = world().page();
  const clicks: unknown[] = [];
  chrome.action.onClicked.addListener((tab: unknown) => clicks.push(tab));
  controls.emit("action.onClicked", { id: 5 });
  expect(clicks).toEqual([{ id: 5 }]);
  expect(() => controls.emit("action.setTitle")).toThrow("is not an event");
  expect(() => controls.emit("nothing.here")).toThrow("is not an event");
});

test("backgroundPageHtml: scripts in order as classic or module scripts, with the service worker stand-ins and event dispatch", () => {
  const sw = backgroundPageHtml({ background: { service_worker: "background.js", type: "module" } });
  expect(sw).toContain('<script type="module" src="/background.js"></script>');
  expect(sw).toContain("self.skipWaiting");
  expect(sw).toContain("self.importScripts");
  expect(sw).toContain('["install", "activate"]');
  const classic = backgroundPageHtml({ background: { scripts: ["a.js", "/b.js"] } });
  expect(classic).toContain('<script src="/a.js"></script>\n<script src="/b.js"></script>');
  expect(classic).not.toContain('type="module"');
  expect(injectPreviewApi(sw)).toContain('<head><script src="/__extkit_preview/api.js"></script>');
});

test("loadPreviewOptions({ background }): the page path, the manifest's own background page, and no background at all", async () => {
  const worker = await build({ "manifest.json": { name: "A", version: "1", background: { service_worker: "bg.js" } } });
  expect(loadPreviewOptions(worker, { background: true }).background).toEqual({ pagePath: BACKGROUND_PAGE_PATH });
  const page = await build({ "manifest.json": { name: "A", version: "1", background: { page: "bg/index.html" } } });
  expect(loadPreviewOptions(page, { background: true }).background).toEqual({ pagePath: "/bg/index.html" });
  const none = await build({ "manifest.json": { name: "A", version: "1" } });
  expect(() => loadPreviewOptions(none, { background: true })).toThrow("no background script to run");
  expect(loadPreviewOptions(worker).background).toBeUndefined();
});

// --- scripting.executeScript with files ------------------------------------------------------------------------------------------

test("executeScript with files loads them in the page one after the other, from the extension's address", async () => {
  const loaded: string[] = [];
  const { chrome } = world().page(OPTIONS, "", { loadScript: async (url) => void loaded.push(url) });
  const results = await chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["a.js", "/lib/b.js"] });
  expect(loaded).toEqual(["http://127.0.0.1:1234/a.js", "http://127.0.0.1:1234/lib/b.js"]);
  expect(results).toEqual([
    { frameId: 0, documentId: "extkit-preview-document" },
    { frameId: 0, documentId: "extkit-preview-document" },
  ]);
});

test("a file that cannot be loaded rejects, and the files after it are not loaded", async () => {
  const loaded: string[] = [];
  const { chrome } = world().page(OPTIONS, "", {
    loadScript: async (url) => {
      loaded.push(url);
      if (url.endsWith("bad.js")) throw new Error("Could not load the script " + url);
    },
  });
  await expect(chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["bad.js", "after.js"] })).rejects.toThrow("Could not load the script http://127.0.0.1:1234/bad.js");
  expect(loaded).toEqual(["http://127.0.0.1:1234/bad.js"]);
});
