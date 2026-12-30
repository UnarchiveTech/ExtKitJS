import { readdirSync, type Dirent } from "node:fs";

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Lists a folder in a fixed order. The file system decides the order of `readdir` and of a glob scan (macOS and Windows
 * sort, Linux does not), and anything built from that order (manifest entries, generated code, the order of
 * dependencies, a migration's file actions) would differ between machines.
 */
export function readDirSorted(dir: string): Dirent[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name));
}

/** Runs a glob scan and returns its matches sorted, for the same reason as `readDirSorted`. */
export async function scanSorted(glob: Bun.Glob, options: Parameters<Bun.Glob["scan"]>[0]): Promise<string[]> {
  return (await Array.fromAsync(glob.scan(options))).sort(byName);
}
