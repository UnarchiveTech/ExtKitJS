// Playwright helper: build the extension, find a Chrome that still accepts --load-extension, and launch it with the
// extension loaded. Playwright is passed in (`chromium` from `@playwright/test`), so extkit does not depend on it.
//
// This file runs on Node and on Bun (it is its own entry point, `extkitjs/playwright`), so it uses no Bun API and
// builds by running the extkit CLI, whose launcher finds Bun when the test runner is Node. Keep it that way: do not
// import build code here, it needs Bun at load time.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isBrandedChromePath, resolveBrowserBinary } from "./browsers/browser";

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

/** Runs `extkit build -b chrome --json` and returns the output folder it reports. */
async function buildForChrome(rootDir: string, command: string[]): Promise<string> {
  const [exe, ...prefix] = command;
  if (!exe) throw new Error("extkitCommand is empty.");
  const child = spawn(exe, [...prefix, "build", "-b", "chrome", "--json", rootDir], { cwd: rootDir, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (code !== 0) throw new Error(`extkit build failed (exit ${code}):\n${(err || out).trim()}`);
  for (const line of out.split(/\r?\n/).reverse()) {
    if (!line.startsWith("{")) continue;
    try {
      const info = JSON.parse(line) as { outDir?: unknown };
      if (typeof info.outDir === "string") return info.outDir;
    } catch { /* not the JSON line */ }
  }
  throw new Error(`extkit build did not report an output folder:\n${out.trim()}`);
}

/**
 * Builds the project for Chrome and launches it in Playwright with the extension loaded.
 *
 * ```ts
 * import { chromium } from "@playwright/test";
 * import { launchPlaywrightExtension } from "extkitjs/testing";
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
  const rootDir = options.rootDir ?? process.env.EXTKIT_ROOT_DIR ?? process.cwd();
  const resolved = resolveBrowserBinary("chrome", { flag: options.binary, rootDir });
  if (!resolved) {
    throw new Error(`No Chrome was found. Run "extkit install-browser chrome" (Chrome for Testing), or pass { binary } or set EXTKIT_CHROMIUM_BINARY.`);
  }
  if (isBrandedChromePath(resolved.path)) {
    throw new Error(
      `${resolved.path} is Google Chrome, which has ignored --load-extension since version 137, so Playwright could not load the extension into it. ` +
        `Run "extkit install-browser chrome" (extkit then prefers Chrome for Testing), or pass { binary } with a Chrome for Testing or Chromium path.`,
    );
  }

  const outDir = await buildForChrome(rootDir, options.extkitCommand ?? [process.execPath, fileURLToPath(new URL("../bin/extkit.mjs", import.meta.url))]);
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-playwright-"));
  let context: TContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      executablePath: resolved.path,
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
      binary: resolved.path,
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
