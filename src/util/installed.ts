import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The package a specifier belongs to: `svelte/compiler` -> `svelte`, `@vue/compiler-sfc` -> `@vue/compiler-sfc`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/**
 * True when `specifier`'s package sits in a `node_modules` folder at or above `fromDir`, the places Node resolution looks.
 *
 * Optional integrations (Vue, Svelte, Tailwind, lightningcss, ...) are probed on every build. Under Bun, resolving a
 * package that is not installed makes the runtime consult the registry (auto-install) whenever no `node_modules`
 * exists, which costs ~200 ms per probe and fetches packages the project never asked for. Checking the folders first
 * keeps the probe a few `stat` calls and keeps the build offline.
 */
export function isPackageInstalled(specifier: string, fromDir: string): boolean {
  return findInstalledDir(specifier, fromDir) !== undefined;
}

/** The folder of the installed package `specifier` belongs to, looking in `node_modules` at and above `fromDir`. */
export function findInstalledDir(specifier: string, fromDir: string): string | undefined {
  const name = packageNameOf(specifier);
  let dir = resolve(fromDir);
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The installed version of a package (from its package.json), or undefined when it is not installed. */
export function installedVersion(specifier: string, fromDir: string): string | undefined {
  const dir = findInstalledDir(specifier, fromDir);
  if (!dir) return undefined;
  try {
    const version = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/** `Bun.resolveSync` that never triggers auto-install: throws like a failed resolve when the package is not installed. */
export function resolveInstalled(specifier: string, fromDir: string): string {
  if (!isPackageInstalled(specifier, fromDir)) {
    throw new Error(`Cannot find package '${packageNameOf(specifier)}' from '${fromDir}': not installed in node_modules`);
  }
  return Bun.resolveSync(specifier, fromDir);
}
