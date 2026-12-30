// Minimal shapes for the optional compilers the framework plugins drive. Each lists only what is called; members that
// older releases lack are optional so the code keeps feature-detecting them.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isPackageInstalled } from "../util/installed";

/** An ES module that may expose its value as `default` (CJS interop). */
export interface DefaultExport {
  default?: unknown;
}

/**
 * Loads an optional package, looking in the project (`rootDir`) and, when given, next to the file being compiled: a
 * plugin created as `vuePlugin()` defaults `rootDir` to the working directory, which is not the project when the
 * CLI is pointed at another folder, while the file being compiled is always inside it.
 * Not installed means not available: probing must not make Bun auto-install it from the registry.
 */
export async function loadOptional<T = DefaultExport>(id: string, rootDir = process.cwd(), fromFile?: string): Promise<T | null> {
  try {
    const base = [...(fromFile ? [dirname(fromFile)] : []), rootDir].find((dir) => isPackageInstalled(id, dir));
    if (!base) return null;
    const req = createRequire(join(base, "package.json"));
    const resolved = req.resolve(id);
    return (await import(resolved)) as T;
  } catch {
    try {
      return (await import(/* @vite-ignore */ id)) as T;
    } catch {
      return null;
    }
  }
}
