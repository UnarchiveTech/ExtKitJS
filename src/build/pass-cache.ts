// Incremental-build pass cache: decides which passes can be restored from the previous output when only a few
// files changed (`extkit dev`). Split out of build.ts.
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { BuildOptions, BuildSessionCache, CachedPassRecord } from "./index";
import type { BuildPassState } from "./pass-context";
import type { ResolvedExtkitConfig } from "../types";

export function isGlobalInvalidatorFile(changedAbs: string): boolean {
  const b = basename(changedAbs).toLowerCase();
  return (
    b.startsWith("extkit.config.") ||
    b.startsWith("wxt.config.") ||
    b === "package.json" ||
    b === "tsconfig.json" ||
    b.startsWith(".env")
  );
}

export interface PassCacheHandle {
  /** Identifies builds whose HTML output can be shared across browsers. */
  crossBrowserKey: string;
  passCache: Map<string, CachedPassRecord> | undefined;
  /** Absolute paths of the files that changed since the previous build (empty for a full build). */
  changedAbsList: string[];
  /** True when passes may be restored from the previous output instead of rebuilt. */
  canUsePassCache: boolean;
  /**
   * Returns the cached record for `passKey` and copies its files into the staging directory when none of the
   * changed files affect it; `null` means the pass must run.
   */
  tryRestorePass: (passKey: string) => Promise<CachedPassRecord | null>;
}

/**
 * The bundler reports files by their real path, and a project folder can be reached through a link (`/var` is `/private/var` on macOS), so a
 * saved file's path is also tried in its real form. A file that is gone has no real path and is compared as it is.
 */
function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function createPassCache(input: {
  config: ResolvedExtkitConfig;
  options: Pick<BuildOptions, "mode" | "changedFiles" | "changedFile">;
  cache: BuildSessionCache | undefined;
  state: BuildPassState;
  finalOutDir: string;
}): PassCacheHandle {
  const { config, options, cache, state, finalOutDir } = input;
  const { emittedOutputs, skippedPasses, passTimings, affectedPasses } = state;
  const crossBrowserKey = `${config.rootDir}|mv${config.manifestVersion}|${options.mode ?? "production"}|${config.minify}|${config.sourcemap}`;
  const passCache = cache ? (cache.passCache ??= new Map()) : undefined;
  const rawChangedList = options.changedFiles ?? (options.changedFile ? [options.changedFile] : []);
  const changedAbsList = rawChangedList.map((f) => resolve(config.rootDir, f));
  const canUsePassCache = Boolean(
    passCache &&
      changedAbsList.length > 0 &&
      !changedAbsList.some(isGlobalInvalidatorFile) &&
      existsSync(finalOutDir),
  );

  const tryRestorePass = async (passKey: string): Promise<CachedPassRecord | null> => {
    if (!canUsePassCache || !passCache || changedAbsList.length === 0) return null;
    const cached = passCache.get(passKey);
    if (!cached) return null;
    if (changedAbsList.some((c) => cached.deps.has(c) || cached.deps.has(realPathOf(c)))) {
      affectedPasses.push(passKey);
      return null;
    }
    for (const rel of cached.relOutputs) {
      if (!existsSync(join(finalOutDir, rel))) return null;
    }
    for (const rel of cached.relOutputs) {
      const dest = join(config.outDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(finalOutDir, rel), dest);
      emittedOutputs.push(dest);
    }
    if (cached.hasWasm) state.hasWasm = true;
    skippedPasses.push(passKey);
    passTimings[passKey] = 0;
    return cached;
  };


  return { crossBrowserKey, passCache, changedAbsList, canUsePassCache, tryRestorePass };
}
