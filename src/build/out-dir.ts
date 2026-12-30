// Output-directory locking and atomic swap. Split out of build.ts.
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
/**
 * ExtKit's build output folder: every browser gets `dist/<browser>-mv<n>` unless the project sets `outDir`. It is not a
 * hidden folder, so it shows in Finder and in a browser's "Load unpacked" dialog. Projects built by an earlier
 * version have `.extension/`; it is still left out of scans and watching, and `extkit build` says it can be removed.
 */
export const DEFAULT_OUT_ROOT = "dist";

/** The folder an earlier version built into. */
export const LEGACY_OUT_ROOT = ".extension";

/** The top folder of a build output inside the project ("dist" for "dist/chrome-mv3"), or undefined when it lies outside. */
export function outDirRoot(rootDir: string, outDir: string): string | undefined {
  const rel = relative(resolve(rootDir), resolve(outDir)).replaceAll("\\", "/");
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split("/")[0];
}

export const outDirLocks = new Map<string, Promise<void>>();

export async function withOutDirLock<T>(outDir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(outDir);
  const prev = outDirLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => {
    release = r;
  });
  outDirLocks.set(key, next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (outDirLocks.get(key) === next) {
      outDirLocks.delete(key);
    }
  }
}

export async function swapStagedOutDir(stageDir: string, finalOutDir: string, keepPreviousAs?: string): Promise<void> {
  const backupDir = `${finalOutDir}.__extkit_prev_${process.pid}_${Date.now()}`;
  let movedExisting = false;
  if (existsSync(finalOutDir)) {
    await rename(finalOutDir, backupDir);
    movedExisting = true;
  }
  try {
    try {
      await rename(stageDir, finalOutDir);
    } catch (e) {
      const code = (e as { code?: string } | undefined)?.code;
      if (code === "EPERM" || code === "EBUSY") {
        await Bun.sleep(50);
        await rename(stageDir, finalOutDir);
      } else {
        throw e;
      }
    }
  } catch (err) {
    if (movedExisting && !existsSync(finalOutDir) && existsSync(backupDir)) {
      await rename(backupDir, finalOutDir).catch(() => {});
    }
    throw err;
  }
  if (movedExisting && existsSync(backupDir)) {
    if (keepPreviousAs) {
      // Keep exactly one earlier build: the one before this is replaced.
      await rm(keepPreviousAs, { recursive: true, force: true }).catch(() => {});
      await rename(backupDir, keepPreviousAs).catch(() => rm(backupDir, { recursive: true, force: true }).catch(() => {}));
    } else {
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
