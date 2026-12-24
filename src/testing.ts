import { join } from "node:path";
import { buildExtension, type BuildOptions } from "./build";
import { createFakeBrowserApi, createFakeStorage, type FakeBrowserApi, type FakeStorageArea } from "./testing/fake-browser";
import type { BuildResult } from "./types";

export {
  createFakeBrowserApi,
  createFakeStorage,
  simulateServiceWorkerRestart,
  type FakeBrowserApi,
  type FakeBrowserApiOptions,
  type FakeStorageArea,
  type InstalledDetails,
} from "./testing/fake-browser";

export {
  launchPlaywrightExtension,
  type PlaywrightChromiumLike,
  type PlaywrightContextLike,
  type PlaywrightExtension,
  type PlaywrightExtensionOptions,
  type PlaywrightWorkerLike,
} from "./playwright";

/**
 * Ready-to-use `fakeBrowser` singleton (WXT `wxt/testing` parity) with `.reset()`.
 */
export const fakeBrowser: FakeBrowserApi & { reset: () => void } = Object.assign(
  createFakeBrowserApi(),
  {
    reset() {
      const fresh = createFakeBrowserApi();
      for (const key of Object.keys(fresh) as Array<keyof FakeBrowserApi>) {
        (fakeBrowser as unknown as Record<string, unknown>)[key] = fresh[key];
      }
    },
  },
);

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
  rootDir = process.env.EXTKIT_ROOT_DIR || process.cwd(),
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
