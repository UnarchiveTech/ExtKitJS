// Post-build steps that only look at the staged output files. Split out of build.ts.
import { createRequire } from "node:module";
import { isPackageInstalled } from "../util/installed";
import { join, relative } from "node:path";
import { compactDirCssSelectors, deduplicateSharedCssChunks } from "./css-post";
import type { PerformanceBudgetsConfig } from "../types";

/**
 * Minifies every emitted CSS file (Lightning CSS when the project has it) and merges rules shared by
 * several files. `stagedOutputs` gains the shared file when one is created.
 */
export async function minifyOutputCss(rootDir: string, stageDir: string, stagedOutputs: string[]): Promise<void> {
  const cssFiles = stagedOutputs.filter((p) => p.endsWith(".css"));
  const lcss = (() => {
    try {
      if (!isPackageInstalled("lightningcss", rootDir)) return undefined;
      const req = createRequire(join(rootDir, "package.json"));
      return req("lightningcss") as {
        transform?: (opts: { filename: string; code: Uint8Array; minify?: boolean }) => { code: Uint8Array };
      };
    } catch {
      return undefined;
    }
  })();
  await Promise.all(
    cssFiles.map(async (cssPath) => {
      const raw = await Bun.file(cssPath).text();
      let next = compactDirCssSelectors(raw);
      if (lcss?.transform) {
        try {
          const transformed = Buffer.from(
            lcss.transform({
              filename: cssPath,
              code: Buffer.from(next, "utf8"),
              minify: true,
            }).code,
          ).toString("utf8");
          if (transformed.length < next.length) {
            next = transformed;
          }
        } catch { /* ignore */ }
      }
      if (next !== raw) await Bun.write(cssPath, next);
    }),
  );
  const sharedCss = await deduplicateSharedCssChunks(cssFiles, stageDir);
  if (sharedCss && !stagedOutputs.includes(sharedCss)) {
    stagedOutputs.push(sharedCss);
  }

}

/** Fails (`onExceed: "error"`) or warns when the staged output is larger than the configured byte budgets. */
export function checkPerformanceBudgets(
  budgets: PerformanceBudgetsConfig,
  stageDir: string,
  stagedOutputs: string[],
): void {
  const ignoreGlobs = (budgets.ignore ?? []).map((p) => new Bun.Glob(p));
  const totals: Record<"background" | "content-script" | "page" | "wasm" | "total", number> = {
    background: 0,
    "content-script": 0,
    page: 0,
    wasm: 0,
    total: 0,
  };
  for (const outPath of stagedOutputs) {
    const rel = relative(stageDir, outPath).replaceAll("\\", "/");
    if (ignoreGlobs.some((g) => g.match(rel))) continue;
    const bytes = Bun.file(outPath).size;
    totals.total += bytes;
    if (rel === "background.js" || rel.startsWith("background/")) totals.background += bytes;
    else if (rel.endsWith(".wasm")) totals.wasm += bytes;
    else if (rel.startsWith("content-scripts/")) totals["content-script"] += bytes;
    else if (rel.endsWith(".html") || rel.startsWith("chunks/")) totals.page += bytes;
  }
  const violations: string[] = [];
  for (const cat of ["background", "content-script", "page", "wasm", "total"] as const) {
    const limit = budgets[cat];
    if (typeof limit === "number" && totals[cat] > limit) {
      violations.push(`${cat}: ${totals[cat]} B exceeds budget ${limit} B`);
    }
  }
  if (violations.length > 0) {
    const msg = `[extkit] Performance budget exceeded:\n  - ${violations.join("\n  - ")}`;
    if (budgets.onExceed === "error") throw new Error(msg);
    console.warn(msg);
  }

}
