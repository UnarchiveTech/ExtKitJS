// Output-directory locking and atomic swap. Split out of build.ts.
import { existsSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
/** ExtKit's build output folder: every browser gets `.extension/<browser>-mv<n>` unless the project sets `outDir`. */
export const DEFAULT_OUT_ROOT = ".extension";

/** The top folder of a build output inside the project (".extension" for ".extension/chrome-mv3"), or undefined when it lies outside. */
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

export async function swapStagedOutDir(stageDir: string, finalOutDir: string): Promise<void> {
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
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
  }
}
