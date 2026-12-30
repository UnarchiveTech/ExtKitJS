// `fakeBrowser` and `createFakeBrowserApi`: a `chrome` / `browser` for unit tests. It is the same implementation as the stand-in
// that `extkit preview --fake-api` gives preview pages (see `./fake-extension`), run against an in-memory page, so the two
// answer alike: values are copied on write and on read, `get` takes defaults, there is `storage.session` and `storage.onChanged`,
// `sync` has Chrome's quotas, and `tabs`, `permissions`, `alarms`, `notifications`, `contextMenus`, `action` and more exist.
import { previewApiMain, type PreviewApiOptions, type PreviewEnv, type StorageLike } from "./fake-extension";

export interface FakeStorageArea {
  /** The items for a key, a list of keys, or an object of defaults (a missing key gives its default); with nothing, every item. */
  get: (keys?: string | string[] | Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
  clear: () => Promise<void>;
}

const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/**
 * A storage area on its own, for code that takes one. Like the browser's it copies what it is given and what it hands out,
 * drops `undefined` values and fills in defaults.
 */
export function createFakeStorage(): FakeStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      if (keys == null) return Object.fromEntries([...store].map(([k, v]) => [k, copy(v)]));
      const out: Record<string, unknown> = {};
      if (typeof keys === "string" || Array.isArray(keys)) {
        for (const k of [keys].flat()) if (store.has(k)) out[k] = copy(store.get(k));
        return out;
      }
      for (const [k, fallback] of Object.entries(keys)) {
        if (store.has(k)) out[k] = copy(store.get(k));
        else if (fallback !== undefined) out[k] = copy(fallback);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        if (v !== undefined) store.set(k, copy(v));
      }
    },
    async remove(keys) {
      for (const k of [keys].flat()) store.delete(k);
    },
    async clear() {
      store.clear();
    },
  };
}

export interface InstalledDetails {
  reason: "install" | "update" | "chrome_update" | "shared_module_update";
  previousVersion?: string;
}

export interface FakeBrowserApiOptions {
  manifest?: Record<string, unknown>;
  /** The messages of the language shown, by name: `{ greet: "Hello $1" }`. */
  messages?: Record<string, string>;
  uiLanguage?: string;
}

/** An extension API namespace the fake simulates. See the testing guide for the list; anything else answers `undefined` and warns once. */
type FakeNamespace = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface FakeBrowserApi {
  runtime: {
    id: string;
    getURL: (path: string) => string;
    getManifest: () => Record<string, unknown>;
    onMessage: {
      addListener: (
        fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void,
      ) => void;
      removeListener: (
        fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void,
      ) => void;
    };
    onInstalled: {
      addListener: (fn: (details: InstalledDetails) => void) => void;
      removeListener: (fn: (details: InstalledDetails) => void) => void;
    };
    sendMessage: (msg: unknown, cb?: (res: unknown) => void) => Promise<unknown>;
  } & Record<string, FakeNamespace>;
  i18n: {
    getMessage: (messageName: string, substitutions?: string | string[]) => string;
    getUILanguage: () => string;
  };
  storage: {
    local: FakeStorageArea & Record<string, FakeNamespace>;
    sync: FakeStorageArea & Record<string, FakeNamespace>;
    session: FakeStorageArea & Record<string, FakeNamespace>;
    managed: FakeStorageArea & Record<string, FakeNamespace>;
    onChanged: { addListener: (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => void; removeListener: (fn: never) => void };
  };
  tabs: FakeNamespace;
  windows: FakeNamespace;
  action: FakeNamespace;
  browserAction: FakeNamespace;
  alarms: FakeNamespace;
  permissions: FakeNamespace;
  notifications: FakeNamespace;
  contextMenus: FakeNamespace;
  menus: FakeNamespace;
  commands: FakeNamespace;
  management: FakeNamespace;
  extension: FakeNamespace;
  identity: FakeNamespace;
  sidePanel: FakeNamespace;
  idle: FakeNamespace;
  /** Every call made through the fake, newest last (up to 500): `{ api: "storage.local.set", args, at }`. */
  readonly calls: Array<{ api: string; args: unknown[]; at: number }>;
  simulateInstalled: (details: InstalledDetails) => void;
  /**
   * Simulates MV3 service worker idle termination & restart: clears all in-memory
   * runtime listeners while preserving `storage.local` / `storage.sync`, then optionally
   * re-runs `setup(api)` to re-register top-level wake listeners.
   */
  restartServiceWorker: (setup?: (api: FakeBrowserApi) => void | Promise<void>) => Promise<void>;
  /**
   * Back to a fresh browser: storage, listeners, alarms, menus, notifications, granted permissions and the call log are
   * emptied. The objects stay the same ones, so a handle saved before the reset (`const { local } = fakeBrowser.storage`)
   * keeps working and reads the new, empty data.
   */
  reset: () => void;
}

/** A page for the fake to live in: its storage and timers are in memory, and nothing is shown or opened. */
function memoryPage(extensionId: string): PreviewEnv {
  const memory = (): StorageLike => {
    const map = new Map<string, string>();
    return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
  };
  const origin = `chrome-extension://${extensionId}`;
  return {
    location: { origin, href: `${origin}/index.html`, search: "", reload() {}, assign() {} },
    localStorage: memory(),
    sessionStorage: memory(),
    addEventListener() {},
    BroadcastChannel: undefined,
    document: { title: "" },
    navigator: { platform: "" },
    open() {
      return undefined;
    },
    close() {},
    console: { warn: (...a) => console.warn(...a), info: () => {}, error: (...a) => console.error(...a) },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    define() {},
  };
}

/**
 * Lightweight fake `chrome` / `browser` API for unit tests (and the same one the preview of a build uses).
 */
export function createFakeBrowserApi(
  extensionId = "extkit-test-id",
  options: FakeBrowserApiOptions = {},
): FakeBrowserApi {
  const uiLanguage = options.uiLanguage ?? "en";
  const manifest = { manifest_version: 3, name: "Extension", version: "0.1.0", ...(options.manifest ?? {}) };
  const settings: PreviewApiOptions = {
    manifest,
    locales: { [uiLanguage]: Object.fromEntries(Object.entries(options.messages ?? {}).map(([name, message]) => [name, { message }])) },
    defaultLocale: uiLanguage,
    locale: uiLanguage,
    seed: {},
    messageMocks: {},
    extensionId,
    messaging: "self",
    product: "fakeBrowser",
  };
  const { api, controls } = previewApiMain(settings, memoryPage(extensionId));
  const fake = api as unknown as FakeBrowserApi;
  Object.defineProperty(fake, "calls", { get: () => controls.calls, configurable: true });
  Object.assign(fake, {
    simulateInstalled(details: InstalledDetails) {
      (api as unknown as { runtime: { onInstalled: { fire: (d: InstalledDetails) => void } } }).runtime.onInstalled.fire(details);
    },
    async restartServiceWorker(setup?: (api: FakeBrowserApi) => void | Promise<void>) {
      controls.clearListeners();
      if (setup) await setup(fake);
    },
    reset() {
      controls.reset();
    },
  });
  return fake;
}

/**
 * Helper to simulate an MV3 service worker restart on a `FakeBrowserApi` instance.
 */
export async function simulateServiceWorkerRestart(
  api: FakeBrowserApi,
  setup?: (api: FakeBrowserApi) => void | Promise<void>,
): Promise<void> {
  await api.restartServiceWorker(setup);
}
