import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Resolves a `extkit` runtime module path whether running from `src/util/*.ts` or bundled `dist/*.js`.
 */
export function resolveRuntimeModule(name: string): string {
  const candidates = [
    join(import.meta.dir, `${name}.ts`),
    join(import.meta.dir, `${name}.js`),
    // From source this file is in src/util/, and the runtime modules are entry points in src/.
    join(dirname(import.meta.dir), `${name}.ts`),
    // From a bundle in dist/ (when the .js next to it is missing): the sources of the installed package.
    join(dirname(import.meta.dir), "src", `${name}.ts`),
  ];
  const found = candidates.find((p) => existsSync(p)) ?? candidates[0]!;
  return found.replaceAll("\\", "/");
}
