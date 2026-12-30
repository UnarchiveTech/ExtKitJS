// Bundles `?worker` and `?script` imports collected while the other passes ran. Split out of build.ts.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { filterPluginsForFormat, formatBuildLogs } from "./util";
import type { ResolvedExtkitConfig } from "../types";

export interface QueuedEntriesInput {
  outDir: string;
  workerEntries: Map<string, string>;
  scriptEntries: Map<string, { outName: string; isModule: boolean }>;
  basePlugins: Array<import("../types").ExtkitPlugin>;
  envDefine: Record<string, string>;
  config: Pick<ResolvedExtkitConfig, "minify" | "dropConsole" | "sourcemap" | "external" | "reactCompiler">;
}

/**
 * Workers become IIFE files under `workers/`; scripts become files under `content-scripts/` (ESM when imported
 * with `?script&module`). Returns every emitted file and whether any of them is WASM.
 */
export async function buildQueuedEntries(input: QueuedEntriesInput): Promise<{ outputs: string[]; hasWasm: boolean }> {
  const { outDir, workerEntries, scriptEntries, basePlugins, envDefine, config } = input;
  const outputs: string[] = [];
  let hasWasm = false;
  if (workerEntries.size > 0) {
    const workersDir = join(outDir, "workers");
    await mkdir(workersDir, { recursive: true });
    for (const [workerInput, outName] of workerEntries.entries()) {
      const wRes = await Bun.build({
        entrypoints: [workerInput],
        outdir: workersDir,
        target: "browser",
        format: "iife",
        splitting: false,
        plugins: filterPluginsForFormat(
          basePlugins.filter((p) => p.name !== "extkit-query-imports"),
          "iife",
          "worker",
        ),
        naming: { entry: outName },
      });
      if (!wRes.success) {
        throw new Error(`Worker build (${workerInput}) failed:\n${formatBuildLogs(wRes.logs)}`);
      }
      for (const out of wRes.outputs) {
        outputs.push(out.path);
        if (out.path.endsWith(".wasm")) hasWasm = true;
      }
    }
  }

  if (scriptEntries.size > 0) {
    const scriptsDir = join(outDir, "content-scripts");
    await mkdir(scriptsDir, { recursive: true });
    for (const [scriptInput, meta] of scriptEntries.entries()) {
      const scriptFormat: "esm" | "iife" = meta.isModule ? "esm" : "iife";
      const sRes = await Bun.build({
        entrypoints: [scriptInput],
        outdir: scriptsDir,
        publicPath: meta.isModule ? "/content-scripts/chunks/" : "/content-scripts/",
        target: "browser",
        format: scriptFormat,
        splitting: false,
        minify: config.minify,
        ...(config.dropConsole ? { drop: ["console"] } : {}),
        sourcemap: config.sourcemap,
        external: config.external,
        reactCompiler: config.reactCompiler,
        plugins: filterPluginsForFormat(
          basePlugins.filter((p) => p.name !== "extkit-query-imports"),
          scriptFormat,
          "script",
        ),
        naming: { entry: meta.outName },
        define: envDefine,
      });
      if (!sRes.success) {
        throw new Error(`Dynamic script build (${scriptInput}) failed:\n${formatBuildLogs(sRes.logs)}`);
      }
      for (const out of sRes.outputs) {
        outputs.push(out.path);
        if (out.path.endsWith(".wasm")) hasWasm = true;
      }
    }
  }

  return { outputs, hasWasm };
}
