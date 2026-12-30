// What the Playwright and Puppeteer helpers share: find a Chrome that accepts --load-extension, and build the project for it.
// Runs on Node and on Bun like the helpers do, so it uses no Bun API and imports no build code (it builds by running the CLI).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isBrandedChromePath, resolveBrowserBinary } from "../browsers/browser";

/** Runs `extkit build -b <browser> --json` and returns the output folder it reports. */
export async function buildForBrowser(browser: "chrome" | "firefox" | "safari", rootDir: string, command: string[]): Promise<string> {
  const [exe, ...prefix] = command;
  if (!exe) throw new Error("extkitCommand is empty.");
  const child = spawn(exe, [...prefix, "build", "-b", browser, "--json", rootDir], { cwd: rootDir, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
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
 * The folder to load: `prebuilt` when the caller already has a build (CI builds once and shares the folder between test shards, or the folder came
 * from another tool), otherwise a fresh build of the project. A prebuilt folder is used as it is, so it must hold `manifest.json`.
 */
export async function builtOrBuild(browser: "chrome" | "firefox" | "safari", rootDir: string, command: string[], prebuilt?: string | undefined): Promise<string> {
  if (prebuilt === undefined) return buildForBrowser(browser, rootDir, command);
  const dir = resolve(rootDir, prebuilt);
  if (!existsSync(resolve(dir, "manifest.json"))) {
    throw new Error(`outDir ${dir} has no manifest.json, so it is not a built extension. Build it first (extkit build -b ${browser}), or leave outDir out and the project is built for you.`);
  }
  return dir;
}

export interface ChromeExtensionSetup {
  rootDir: string;
  /** The Chrome that will be started. */
  binary: string;
  /** The folder that was built and must be loaded. */
  outDir: string;
}

/**
 * Finds a Chrome that still accepts `--load-extension` and builds the project for it. `tool` names the test tool in the
 * message when only Google Chrome 137 or later is installed, which ignores the flag.
 */
export async function prepareChromeExtension(
  options: { rootDir?: string | undefined; binary?: string | undefined; outDir?: string | undefined; extkitCommand: string[] },
  tool: string,
): Promise<ChromeExtensionSetup> {
  const rootDir = options.rootDir ?? process.env.EXTKIT_ROOT_DIR ?? process.cwd();
  const resolved = resolveBrowserBinary("chrome", { flag: options.binary, rootDir });
  if (!resolved) {
    throw new Error(`No Chrome was found. Run "extkit install-browser chrome" (Chrome for Testing), or pass { binary } or set EXTKIT_CHROMIUM_BINARY.`);
  }
  if (isBrandedChromePath(resolved.path)) {
    throw new Error(
      `${resolved.path} is Google Chrome, which has ignored --load-extension since version 137, so ${tool} could not load the extension into it. ` +
        `Run "extkit install-browser chrome" (extkit then prefers Chrome for Testing), or pass { binary } with a Chrome for Testing or Chromium path.`,
    );
  }
  const outDir = await builtOrBuild("chrome", rootDir, options.extkitCommand, options.outDir);
  return { rootDir, binary: resolved.path, outDir };
}
