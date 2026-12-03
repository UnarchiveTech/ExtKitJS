import { join } from "node:path";
import { buildExtension, type BuildOptions } from "./build";
import type { BuildResult } from "./types";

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
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async clear() {
      store.clear();
    },
  };
}

export {
  launchTestExtension,
  type LaunchTestExtensionOptions,
  type TestExtensionHandle,
  type TestExtensionPage,
} from "./test-runner";

export interface InstalledDetails {
  reason: "install" | "update" | "chrome_update" | "shared_module_update";
  previousVersion?: string;
}

export interface FakeBrowserApi {
  runtime: {
    getURL: (path: string) => string;
    onMessage: {
      addListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void) => void;
      removeListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void) => void;
    };
    onInstalled: {
      addListener: (fn: (details: InstalledDetails) => void) => void;
      removeListener: (fn: (details: InstalledDetails) => void) => void;
    };
    sendMessage: (msg: unknown, cb?: (res: unknown) => void) => Promise<unknown>;
  };
  storage: {
    local: FakeStorageArea;
    sync: FakeStorageArea;
  };
  simulateInstalled: (details: InstalledDetails) => void;
}

/**
 * Lightweight fake `chrome` / `browser` API for unit-testing RPC and messaging in `bun test`.
 */
export function createFakeBrowserApi(extensionId = "bunext-test-id"): FakeBrowserApi {
  const listeners = new Set<
    (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void
  >();
  const installedListeners = new Set<(details: InstalledDetails) => void>();
  return {
    runtime: {
      getURL: (p: string) => `chrome-extension://${extensionId}/${p.replace(/^\/+/, "")}`,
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
          let responded = false;
          let asyncPending = false;
          const sendResponse = (res: unknown) => {
            if (responded) return;
            responded = true;
            cb?.(res);
            resolve(res);
          };
          for (const fn of listeners) {
            const ret = fn(msg, { id: extensionId }, sendResponse);
            if (ret === true) asyncPending = true;
          }
          if (!responded && !asyncPending) {
            cb?.(undefined);
            resolve(undefined);
          }
        }),
    },
    storage: {
      local: createFakeStorage(),
      sync: createFakeStorage(),
    },
    simulateInstalled(details) {
      for (const fn of installedListeners) fn(details);
    },
  };
}

export interface ExtensionTestContext {
  build: BuildResult;
  manifest: Record<string, unknown>;
  storage: FakeStorageArea;
  readOutput: (relPath: string) => Promise<string>;
  getPopupHtml: () => Promise<string | undefined>;
}

/**
 * Builds the extension and provides a lightweight test context for verifying
 * manifest, emitted outputs, storage, and popup HTML in `bun test`.
 */
export async function createExtensionTestContext(
  rootDir = process.env.BUNEXT_ROOT_DIR || process.cwd(),
  options: BuildOptions = {},
): Promise<ExtensionTestContext> {
  const build = await buildExtension(rootDir, options);
  const manifest = (await Bun.file(build.manifestPath).json()) as Record<string, unknown>;
  const storage = createFakeStorage();

  return {
    build,
    manifest,
    storage,
    readOutput: (relPath: string) => Bun.file(join(build.outDir, relPath)).text(),
    getPopupHtml: async () => {
      const action = (manifest.action ?? manifest.browser_action) as
        | { default_popup?: string }
        | undefined;
      if (!action?.default_popup) return undefined;
      return Bun.file(join(build.outDir, action.default_popup)).text();
    },
  };
}
