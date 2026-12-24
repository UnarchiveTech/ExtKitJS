import { createFakeBrowserApi } from "../../../src/testing/fake-browser";

/**
 * Installs a simulated extension API onto `globalThis.chrome` / `globalThis.browser`
 * when the UI is opened on a regular HTTP(S) web page instead of an extension origin.
 */
export function installWebDemoAdapter() {
  const g = globalThis as any;
  if (g.chrome?.runtime?.id) return;

  const fake = createFakeBrowserApi("web-demo");
  fake.runtime.getURL = (path: string) => `./${path.replace(/^\/+/, "")}`;
  g.chrome = fake;
  g.browser = fake;
}

installWebDemoAdapter();
