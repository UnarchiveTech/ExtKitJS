import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Resolves a `bunext` runtime module path whether running from `src/*.ts` or bundled `dist/*.js`.
 */
export function resolveRuntimeModule(name: "client" | "react" | "storage"): string {
  const candidates = [
    join(import.meta.dir, `${name}.ts`),
    join(import.meta.dir, `${name}.js`),
    join(dirname(import.meta.dir), "src", `${name}.ts`),
  ];
  const found = candidates.find((p) => existsSync(p)) ?? candidates[0]!;
  return found.replaceAll("\\", "/");
}
