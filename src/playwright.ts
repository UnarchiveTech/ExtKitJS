// Playwright helper: build the extension, find a Chrome that still accepts --load-extension, and launch it with the
// extension loaded. Playwright is passed in (`chromium` from `@playwright/test`), so extkit does not depend on it.
//
// This file runs on Node and on Bun (it is its own entry point, `extkitjs/playwright`), so it uses no Bun API and
// builds by running the extkit CLI, whose launcher finds Bun when the test runner is Node. Keep it that way: do not
// import build code here, it needs Bun at load time.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareChromeExtension } from "./util/chrome-launch";

/** The part of a Playwright service worker this helper uses. */
export interface PlaywrightWorkerLike {
  url(): string;
}

/** The part of a Playwright `BrowserContext` this helper uses; the real one is returned to you unchanged. */
export interface PlaywrightContextLike {
  serviceWorkers(): PlaywrightWorkerLike[];
  waitForEvent(event: "serviceworker", options?: { timeout?: number }): Promise<PlaywrightWorkerLike>;
  close(): Promise<unknown>;
}

/** The part of Playwright's `chromium` this helper uses. */
export interface PlaywrightChromiumLike<TContext extends PlaywrightContextLike> {
  launchPersistentContext(
    userDataDir: string,
    options: { executablePath: string; headless: boolean; args: string[] },
  ): Promise<TContext>;
}

export interface PlaywrightExtensionOptions {
  /** Project folder. Default: `EXTKIT_ROOT_DIR` or the current folder. */
  rootDir?: string;
  /** Chrome to use. Default: the usual extkit order (`EXTKIT_CHROMIUM_BINARY`, config, `extkit install-browser chrome`, system). */
  binary?: string;
  /** Run without a window. Default: true. */
  headless?: boolean;
  /** Extra browser arguments. */
  args?: string[];
  /** How long to wait for the extension's service worker. Default: 10000. */
  timeoutMs?: number;
  /**
   * A folder that is already built (for example `.output/chrome-mv3`): it is loaded as it is and the project is not built, so CI can build once and
   * share the folder between test shards. Relative to `rootDir`. It must hold `manifest.json`.
   */
  outDir?: string;
  /** The command that runs extkit, before its arguments. Default: this package's launcher, run by the current runtime. */
  extkitCommand?: string[];
}

export interface PlaywrightExtension<TContext> {
  context: TContext;
  /** The extension's id, read from its service worker's address. */
  extensionId: string;
  /** The folder that was built and loaded. */
  outDir: string;
  /** The Chrome that was started. */
  binary: string;
  /** Closes the browser and removes its throwaway profile. */
  close: () => Promise<void>;
}

/**
 * Builds the project for Chrome and launches it in Playwright with the extension loaded.
 *
 * ```ts
 * import { chromium } from "@playwright/test";
 * import { launchPlaywrightExtension } from "extkitjs/playwright";
 * const { context, extensionId, close } = await launchPlaywrightExtension(chromium);
 * ```
 *
 * Needs a Chrome that still accepts `--load-extension`: Chrome for Testing (`extkit install-browser chrome`) or Chromium.
 * Google Chrome 137 and later ignores the flag, so this stops with a message instead of starting a browser that
 * would never load the extension.
 */
export async function launchPlaywrightExtension<TContext extends PlaywrightContextLike>(
  chromium: PlaywrightChromiumLike<TContext>,
  options: PlaywrightExtensionOptions = {},
): Promise<PlaywrightExtension<TContext>> {
  const { binary, outDir } = await prepareChromeExtension(
    { rootDir: options.rootDir, binary: options.binary, outDir: options.outDir, extkitCommand: options.extkitCommand ?? [process.execPath, fileURLToPath(new URL("../bin/extkit.mjs", import.meta.url))] },
    "Playwright",
  );
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-playwright-"));
  let context: TContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      executablePath: binary,
      headless: options.headless ?? true,
      args: [`--disable-extensions-except=${outDir}`, `--load-extension=${outDir}`, ...(options.args ?? [])],
    });
    const timeout = options.timeoutMs ?? 10_000;
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout }));
    const extensionId = new URL(worker.url()).host;
    const started = context;
    return {
      context: started,
      extensionId,
      outDir,
      binary,
      close: async () => {
        await started.close().catch(() => {});
        await rm(profileDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await context?.close().catch(() => {});
    await rm(profileDir, { recursive: true, force: true });
    throw err;
  }
}
