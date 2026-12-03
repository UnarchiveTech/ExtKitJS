/**
 * Unified WebExtension `browser` global wrapper (`globalThis.browser ?? globalThis.chrome`).
 */
export const browser: any = new Proxy(
  {},
  {
    get(_target, prop) {
      const root = (globalThis as any).browser ?? (globalThis as any).chrome;
      return root?.[prop];
    },
  },
);
