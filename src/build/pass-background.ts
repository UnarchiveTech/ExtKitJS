// Background script pass (service worker for MV3, classic script for MV2). Split out of build.ts.
import { dirname, join, relative, resolve } from "node:path";
import type { BuildPassContext } from "./pass-context";
import { createDepTrackerPlugin, filterPluginsForFormat, formatBuildLogs, sanitizeIifeImportMeta } from "./util";
import { outputsFromMetafile } from "./size";
import type { DiscoveredEntrypoint, ExtkitPlugin } from "../types";

export async function runBackgroundPass(
  ctx: BuildPassContext,
  input: { entries: DiscoveredEntrypoint[]; plugins: ExtkitPlugin[]; format: "esm" | "iife" },
): Promise<void> {
  const { config, state, envDefine, envObj, buildRootDir } = ctx;
  const { entries, plugins, format } = input;
  if (entries.length === 0) return;
  const cached = await ctx.tryRestorePass("background");
  if (cached) {
    if (cached.backgroundRel) state.backgroundFile = join(config.outDir, cached.backgroundRel);
    return;
  }
  const t0 = performance.now();
  const deps = new Set<string>(entries.map((e) => resolve(e.inputPath)));
  const passPlugins = [createDepTrackerPlugin(deps), ...plugins];
  state.pluginReport.push({
    pass: "background",
    backend: "bun",
    plugins: plugins.map((p) => p.name),
  });
  const bgRoot = entries[0]!.inputPath.replaceAll("\\", "/").endsWith("/.extkit/background.ts")
    ? dirname(entries[0]!.inputPath)
    : buildRootDir;
  const bgResult = await Bun.build({
    metafile: true,
    entrypoints: entries.map((e) => e.inputPath),
    root: bgRoot,
    outdir: config.outDir,
    publicPath: "/",
    target: "browser",
    format: format,
    splitting: false,
    minify: config.minify,
    ...(config.dropConsole ? { drop: ["console"] } : {}),
    sourcemap: config.sourcemap,
    external: config.external,
    reactCompiler: config.reactCompiler,
    plugins: filterPluginsForFormat(passPlugins, format, "background"),
    naming: {
      entry: entries.length === 1 ? "background.[ext]" : "[dir]/[name].[ext]",
      asset: "assets/[name]-[hash].[ext]",
    },
    define: {
      ...envDefine,
      "import.meta.env.ENTRYPOINT": JSON.stringify(entries[0]?.name ?? "background"),
    },
  });

  if (!bgResult.success) {
    const details = formatBuildLogs(bgResult.logs);
    const hint =
      format === "iife"
        ? "\nNote: Chrome/Edge MV2 background scripts are classic IIFE scripts and cannot use top-level await."
        : "";
    throw new Error(`Background build failed:\n${details}${hint}`);
  }

  state.backgroundSizes.push(...outputsFromMetafile(bgResult.metafile));
  const bgJsOutputs: string[] = [];
  const relOutputs: string[] = [];
  let bgWasm = false;
  for (const out of bgResult.outputs) {
    state.emittedOutputs.push(out.path);
    relOutputs.push(relative(config.outDir, out.path).replaceAll("\\", "/"));
    if (out.path.endsWith(".wasm")) {
      state.hasWasm = true;
      bgWasm = true;
    }
    if (out.path.endsWith(".js")) bgJsOutputs.push(out.path);
    if (out.kind === "entry-point" && out.path.endsWith(".js")) {
      state.backgroundFile = out.path;
    }
  }
  if (format === "iife") {
    await sanitizeIifeImportMeta(bgJsOutputs, envObj);
  }
  state.passTimings["background"] = Math.round((performance.now() - t0) * 100) / 100;
  ctx.passCache?.set("background", {
    deps,
    relOutputs,
    backgroundRel: state.backgroundFile ? relative(config.outDir, state.backgroundFile).replaceAll("\\", "/") : undefined,
    hasWasm: bgWasm,
  });
}
