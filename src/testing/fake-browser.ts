export interface FakeStorageArea {
  get: (keys?: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
  clear: () => Promise<void>;
}

export function createFakeStorage(): FakeStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      if (keys == null) return Object.fromEntries(store.entries());
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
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
  messages?: Record<string, string>;
  uiLanguage?: string;
}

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
  };
  i18n: {
    getMessage: (messageName: string, substitutions?: string | string[]) => string;
    getUILanguage: () => string;
  };
  storage: {
    local: FakeStorageArea;
    sync: FakeStorageArea;
  };
  simulateInstalled: (details: InstalledDetails) => void;
  /**
   * Simulates MV3 service worker idle termination & restart: clears all in-memory
   * runtime listeners while preserving `storage.local` / `storage.sync`, then optionally
   * re-runs `setup(api)` to re-register top-level wake listeners.
   */
  restartServiceWorker: (setup?: (api: FakeBrowserApi) => void | Promise<void>) => Promise<void>;
}

/**
 * Lightweight browser-safe fake `chrome` / `browser` API for web previews and unit tests.
 */
export function createFakeBrowserApi(
  extensionId = "extkit-test-id",
  options: FakeBrowserApiOptions = {},
): FakeBrowserApi {
  const listeners = new Set<
    (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void
  >();
  const installedListeners = new Set<(details: InstalledDetails) => void>();
  const manifest = {
    manifest_version: 3,
    name: "Extension",
    version: "0.1.0",
    ...(options.manifest ?? {}),
  };
  const messages = options.messages ?? {};
  const uiLanguage = options.uiLanguage ?? "en";

  const api: FakeBrowserApi = {
    runtime: {
      id: extensionId,
      getURL: (p: string) => `chrome-extension://${extensionId}/${p.replace(/^\/+/, "")}`,
      getManifest: () => manifest,
      onMessage: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
      onInstalled: {
        addListener: (fn) => installedListeners.add(fn),
        removeListener: (fn) => installedListeners.delete(fn),
      },
      sendMessage: (msg, cb) =>
        new Promise((resolve) => {
          // Messages and answers are copied, as they are between real extension contexts: a listener that changes
          // the object it receives does not change the sender's object.
          const copy = <T,>(value: T): T => {
            try {
              return structuredClone(value);
            } catch {
              return value;
            }
          };
          // With nothing listening the promise resolves undefined (not the browser's "Receiving end does not exist"
          // error), so a test that sends before the background is set up does not have to catch it.
          let responded = false;
          let asyncPending = false;
          const sendResponse = (res: unknown) => {
            if (responded) return;
            responded = true;
            const answer = copy(res);
            cb?.(answer);
            resolve(answer);
          };
          for (const fn of listeners) {
            const ret = fn(copy(msg), { id: extensionId }, sendResponse);
            if (ret === true) asyncPending = true;
          }
          if (!responded && !asyncPending) {
            cb?.(undefined);
            resolve(undefined);
          }
        }),
    },
    i18n: {
      // Like the browser: a name that is not in the messages gives "", and $1..$9 take the substitutions ($$ is a dollar sign).
      getMessage: (messageName: string, substitutions?: string | string[]) => {
        const text = messages[messageName];
        if (text === undefined) return "";
        const subs = substitutions === undefined ? [] : Array.isArray(substitutions) ? substitutions : [substitutions];
        return text.replace(/\$(\$|[1-9])/g, (_m, c: string) => (c === "$" ? "$" : (subs[Number(c) - 1] ?? "")));
      },
      getUILanguage: () => uiLanguage,
    },
    storage: {
      local: createFakeStorage(),
      sync: createFakeStorage(),
    },
    simulateInstalled(details) {
      for (const fn of installedListeners) fn(details);
    },
    async restartServiceWorker(setup) {
      listeners.clear();
      installedListeners.clear();
      if (setup) await setup(api);
    },
  };
  return api;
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
