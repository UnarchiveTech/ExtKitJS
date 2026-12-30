import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Evaluates a `Bun.build({ format: "cjs" })` output by writing it to a short-lived file next to
 * `originPath` and loading it through the normal module loader. This replaces `new Function()`
 * evaluation: module resolution, stack traces and source locations behave like regular code, and
 * no string-to-code evaluation is involved.
 */
export function evaluateCjsBundle(js: string, originPath: string, req: NodeRequire): unknown {
  const suffix = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = join(dirname(originPath), `.extkit-eval-${suffix}.cjs`);
  writeFileSync(tmpPath, js, "utf8");
  try {
    return req(tmpPath);
  } finally {
    try {
      delete req.cache[tmpPath];
    } catch { /* ignore */ }
    try {
      rmSync(tmpPath, { force: true });
    } catch { /* ignore */ }
  }
}
