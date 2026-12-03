/**
 * Built-in WebExtension i18n helper wrapping `browser.i18n` / `chrome.i18n`
 * with safe fallbacks for non-extension test environments.
 */
export const i18n = {
  t(key: string, substitutions?: string | string[]): string {
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    if (api?.i18n?.getMessage) {
      const msg = api.i18n.getMessage(key, substitutions);
      if (msg) return msg;
    }
    return key;
  },

  getUILanguage(): string {
    const api = (globalThis as any).browser ?? (globalThis as any).chrome;
    if (api?.i18n?.getUILanguage) {
      return api.i18n.getUILanguage();
    }
    return globalThis.navigator?.language || "en";
  },
};
