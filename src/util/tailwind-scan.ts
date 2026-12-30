import { existsSync } from "node:fs";
import { isAbsolute, relative } from "node:path";

/** A Tailwind class scan that a dev session keeps between builds: the scanner and every class it has found. */
export interface TailwindScan {
  scanner: { scan(): string[]; scanFiles(input: Array<{ file: string; extension: string }>): string[] };
  candidates: Set<string>;
}

/**
 * What a dev rebuild lets the Tailwind scan reuse. `scans` lives for the dev session (by folder scanned) and `changed` is
 * the files the watcher reported (absolute); without it, every build scans the whole folder.
 */
export interface TailwindScanning {
  scans: Map<string, TailwindScan>;
  changed: string[] | undefined;
}

/** A change that can alter which classes exist or how they compile, so the next scan starts over. */
const TAILWIND_RESCAN_FILE = /(^|[\\/])(tailwind\.config\.[cm]?[jt]s|package\.json|tsconfig\.json|extkit\.config\.[^\\/]+|wxt\.config\.[^\\/]+)$|\.css$/;
const TAILWIND_SKIPPED_DIRS = ["node_modules", ".git", "dist", ".extension", ".output", ".wxt", "build"];

/**
 * The classes found under `scanBase`. The first time, and after a change to a stylesheet or a config, the whole folder is
 * scanned. Otherwise only the files that changed are read and their classes are added, as Tailwind's own dev servers do:
 * a class that was removed stays in the list until the session restarts, which can only add rules, never drop one.
 */
export function tailwindCandidates(
  oxide: { Scanner: new (opts: unknown) => TailwindScan["scanner"] },
  scanBase: string,
  scanning: TailwindScanning | undefined,
): string[] {
  const kept = scanning?.scans.get(scanBase);
  const changed = scanning?.changed;
  if (kept && changed && changed.length > 0 && !changed.some((f) => TAILWIND_RESCAN_FILE.test(f))) {
    const files: Array<{ file: string; extension: string }> = [];
    for (const file of changed) {
      const rel = relative(scanBase, file).replaceAll("\\", "/");
      if (rel.startsWith("..") || isAbsolute(rel) || TAILWIND_SKIPPED_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`))) continue;
      if (!existsSync(file)) continue;
      files.push({ file, extension: file.includes(".") ? (file.split(".").pop() ?? "") : "" });
    }
    if (files.length > 0) for (const c of kept.scanner.scanFiles(files)) kept.candidates.add(c);
    return [...kept.candidates];
  }
  const scanner = new oxide.Scanner({
    sources: [
      { base: scanBase, pattern: "**/*", negated: false },
      ...TAILWIND_SKIPPED_DIRS.map((d) => ({ base: scanBase, pattern: `${d}/**`, negated: true })),
    ],
  });
  const candidates = new Set(scanner.scan());
  scanning?.scans.set(scanBase, { scanner, candidates });
  return [...candidates];
}
