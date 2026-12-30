// `ext.storage` for `launchTestExtension`: set up and read the extension's storage from a test, the same way in Chrome
// and in Firefox. It runs a small function inside the extension's background (service worker or page) through the
// handle's `serviceWorker.evaluate`.

export type StorageArea = "local" | "sync" | "session";

export interface TestExtensionStorage {
  /** Writes the items (values must be JSON-serializable). */
  set(items: Record<string, unknown>, area?: StorageArea): Promise<void>;
  /** Reads the keys; with no keys, everything in the area. */
  get(keys?: string | string[] | null, area?: StorageArea): Promise<Record<string, unknown>>;
  remove(keys: string | string[], area?: StorageArea): Promise<void>;
  /** Empties the area. */
  clear(area?: StorageArea): Promise<void>;
}

interface StorageAreaLike {
  [method: string]: (...args: unknown[]) => unknown;
}
interface ExtensionApiLike {
  storage?: Record<string, StorageAreaLike | undefined>;
  runtime?: { lastError?: { message: string } };
}

type Evaluate = <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>;

/**
 * Runs inside the extension, so it uses nothing from this file: the function is turned into text and sent over. Both the
 * Promise-based `browser.storage` and the callback-based `chrome.storage` are handled, and the result travels as JSON so
 * Firefox's protocol does not turn objects into its own value format.
 */
export const runStorageOp = async (op: string, area: string, argJson: string): Promise<string> => {
  const g = globalThis as unknown as { browser?: ExtensionApiLike; chrome?: ExtensionApiLike };
  const promiseStyle = Boolean(g.browser?.storage);
  const api = promiseStyle ? g.browser : g.chrome;
  const store = api?.storage?.[area];
  if (!store) {
    throw new Error(`storage.${area} is not available in the extension. Does its manifest have the "storage" permission?`);
  }
  const arg = JSON.parse(argJson);
  const call = (fn: string, ...params: unknown[]): Promise<unknown> =>
    promiseStyle
      ? Promise.resolve(store[fn]!(...params))
      : new Promise((resolve, reject) => {
          store[fn]!(...params, (value: unknown) => {
            const error = api?.runtime?.lastError;
            if (error) reject(new Error(error.message));
            else resolve(value);
          });
        });
  let out: unknown = null;
  if (op === "set") await call("set", arg);
  else if (op === "get") out = await call("get", arg);
  else if (op === "remove") await call("remove", arg);
  else if (op === "clear") await call("clear");
  else throw new Error(`Unknown storage operation "${op}".`);
  return JSON.stringify(out ?? null);
};

/**
 * `retryMs`: right after the browser starts, the extension's APIs can be missing for a moment, so "not available" is tried
 * again for this long before it is reported (a manifest without the `storage` permission fails the same way, a little later).
 */
export function createStorageHelpers(evaluate: Evaluate, { retryMs = 3000 }: { retryMs?: number } = {}): TestExtensionStorage {
  const run = async (op: string, area: StorageArea, arg: unknown): Promise<unknown> => {
    const deadline = Date.now() + retryMs;
    for (;;) {
      try {
        const text = await evaluate(runStorageOp as never, op, area, JSON.stringify(arg ?? null));
        return JSON.parse(String(text));
      } catch (err) {
        if (Date.now() >= deadline || !String(err instanceof Error ? err.message : err).includes("is not available in the extension")) throw err;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  };
  return {
    async set(items, area = "local") {
      await run("set", area, items);
    },
    async get(keys = null, area = "local") {
      return ((await run("get", area, keys)) ?? {}) as Record<string, unknown>;
    },
    async remove(keys, area = "local") {
      await run("remove", area, keys);
    },
    async clear(area = "local") {
      await run("clear", area, null);
    },
  };
}
