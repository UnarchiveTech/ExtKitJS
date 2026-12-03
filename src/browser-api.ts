export interface BrowserApiAugmentation {}

export type BrowserApi = BrowserApiAugmentation extends { browser: infer B }
  ? B
  : any;

/**
 * Unified WebExtension `browser` global wrapper (`globalThis.browser ?? globalThis.chrome`).
 */
export const browser: BrowserApi = new Proxy(
  {},
  {
    get(_target, prop) {
      const root = (globalThis as any).browser ?? (globalThis as any).chrome;
      return root?.[prop];
    },
  },
) as BrowserApi;
