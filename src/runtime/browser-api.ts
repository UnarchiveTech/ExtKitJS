// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface BrowserApiAugmentation {}

export type BrowserApi = BrowserApiAugmentation extends { browser: infer B }
  ? B
  : // Without `@types`/an augmentation the whole WebExtension surface is unknown to us; `any` is the honest
    // default for a public type users index freely. Augment `BrowserApiAugmentation` to get real types.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any;

const EVENT_METHODS = new Set([
  "addListener",
  "removeListener",
  "hasListener",
  "hasListeners",
  "addRules",
  "getRules",
  "removeRules",
]);

function isPromiseLike(val: unknown): val is Promise<unknown> {
  return Boolean(val) && (typeof val === "object" || typeof val === "function") && typeof (val as { then?: unknown }).then === "function";
}

/** A WebExtension namespace object; members are checked by `typeof` before use. */
type NamespaceLike = Record<string | symbol, unknown>;
type ChromeRootLike = { runtime?: { lastError?: { message?: string } } };

function wrapNamespace(target: NamespaceLike, rootChrome: ChromeRootLike): unknown {
  return new Proxy(target, {
    get(obj, prop) {
      const value = obj[prop];
      if (value === null || value === undefined) return value;
      if (typeof value === "object") {
        return wrapNamespace(value as NamespaceLike, rootChrome);
      }
      if (typeof value !== "function") return value;
      if (typeof prop === "string" && EVENT_METHODS.has(prop)) {
        return value.bind(obj);
      }
      return (...args: unknown[]) => {
        if (typeof args[args.length - 1] === "function") {
          return value.apply(obj, args);
        }
        // Synchronous getters in WebExtension APIs (e.g. runtime.getURL / getManifest)
        if (prop === "getURL" || prop === "getManifest" || prop === "connect") {
          return value.apply(obj, args);
        }
        let settled = false;
        let resolveFn!: (v: unknown) => void;
        let rejectFn!: (e: unknown) => void;
        const promise = new Promise((res, rej) => {
          resolveFn = res;
          rejectFn = rej;
        });
        try {
          const cb = (...cbArgs: unknown[]) => {
            if (settled) return;
            settled = true;
            const lastErr = rootChrome?.runtime?.lastError;
            if (lastErr) {
              rejectFn(new Error(lastErr.message ?? String(lastErr)));
            } else {
              resolveFn(cbArgs.length <= 1 ? cbArgs[0] : cbArgs);
            }
          };
          const ret = value.apply(obj, [...args, cb]);
          if (isPromiseLike(ret)) {
            settled = true;
            return ret;
          }
          if (ret !== undefined) {
            settled = true;
            return ret;
          }
          return promise;
        } catch (err) {
          if (!settled) {
            // Retry without trailing callback if signature forbids extra callback arg
            try {
              return value.apply(obj, args);
            } catch {
              return Promise.reject(err);
            }
          }
          return promise;
        }
      };
    },
  });
}

/**
 * The `@__PURE__` mark lets a bundler drop this proxy, and the helpers under it, from a content script that never touches
 * `browser` (it is about 1.3 KB otherwise: `new Proxy(...)` at top level counts as a side effect).
 *
 * Unified WebExtension `browser` wrapper (`globalThis.browser` or Promise-wrapped `globalThis.chrome` for MV2/MV3 parity).
 */
export const browser: BrowserApi = /* @__PURE__ */ new Proxy(
  {},
  {
    get(_target, prop) {
      const globals = globalThis as unknown as { browser?: NamespaceLike | undefined; chrome?: (NamespaceLike & ChromeRootLike) | undefined };
      const nativeBrowser = globals.browser;
      if (nativeBrowser) return nativeBrowser[prop];
      const chromeRoot = globals.chrome;
      if (!chromeRoot) return undefined;
      const val = chromeRoot[prop];
      if (val && typeof val === "object") {
        return wrapNamespace(val as NamespaceLike, chromeRoot);
      }
      return typeof val === "function" ? val.bind(chromeRoot) : val;
    },
  },
) as BrowserApi;
