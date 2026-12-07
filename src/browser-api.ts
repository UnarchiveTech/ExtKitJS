export interface BrowserApiAugmentation {}

export type BrowserApi = BrowserApiAugmentation extends { browser: infer B }
  ? B
  : any;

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
  return Boolean(val) && (typeof val === "object" || typeof val === "function") && typeof (val as any).then === "function";
}

function wrapNamespace(target: any, rootChrome: any): any {
  return new Proxy(target, {
    get(obj, prop) {
      const value = obj[prop];
      if (value === null || value === undefined) return value;
      if (typeof value === "object") {
        return wrapNamespace(value, rootChrome);
      }
      if (typeof value !== "function") return value;
      if (typeof prop === "string" && (EVENT_METHODS.has(prop) || prop.startsWith("getURL") || prop === "connect" || prop === "sendNativeMessage" ? false : false)) {
        return value.bind(obj);
      }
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
              const direct = value.apply(obj, args);
              if (isPromiseLike(direct)) return direct;
              return direct;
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
 * Unified WebExtension `browser` wrapper (`globalThis.browser` or Promise-wrapped `globalThis.chrome` for MV2/MV3 parity).
 */
export const browser: BrowserApi = new Proxy(
  {},
  {
    get(_target, prop) {
      const nativeBrowser = (globalThis as any).browser;
      if (nativeBrowser) return nativeBrowser[prop];
      const chromeRoot = (globalThis as any).chrome;
      if (!chromeRoot) return undefined;
      const val = chromeRoot[prop];
      if (val && typeof val === "object") {
        return wrapNamespace(val, chromeRoot);
      }
      return typeof val === "function" ? val.bind(chromeRoot) : val;
    },
  },
) as BrowserApi;
