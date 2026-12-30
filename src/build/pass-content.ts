// Content script passes: one build per script, or one batched build for plain classic scripts.
// Split out of build.ts.
import { basename, join, relative, resolve } from "node:path";
import { rename } from "node:fs/promises";
import { createExtensionAssetsPlugin } from "./bundler-plugins";
import type { BuildPassContext } from "./pass-context";
import { outputsFromMetafile } from "./size";
import { createDepTrackerPlugin, filterPluginsForFormat, formatBuildLogs, sanitizeIifeImportMeta, svelteConditions } from "./util";
import type { BuiltContentOutput } from "./manifest";
import { createRpcPlugin } from "./rpc-plugin";
import type { DiscoveredEntrypoint, ExtkitPlugin } from "../types";

export interface ContentPassPlugins {
  /** Plugins without the public-asset plugin; each content build adds its own so it can track used assets. */
  basePluginsNoAssets: ExtkitPlugin[];
  mainWorldClientPlugins: ExtkitPlugin[];
}

export async function runContentPass(
  ctx: BuildPassContext,
  plugins: ContentPassPlugins,
  entry: DiscoveredEntrypoint,
): Promise<BuiltContentOutput> {
  const { config, state, envDefine, envObj } = ctx;
  const { basePluginsNoAssets, mainWorldClientPlugins } = plugins;
  const passKey = `content:${entry.name}`;
  const effectiveWorld = config.manifestVersion === 2 ? undefined : entry.world;
  const isEsmContent = entry.format === "esm";
  if (effectiveWorld === "MAIN" && isEsmContent) {
    throw new Error(
      `Content script "${entry.name}" cannot combine format: "esm" with world: "MAIN" (page context lacks chrome.runtime.getURL). Use format: "iife" or registerMainWorldRpcRelay().`,
    );
  }
  const cached = await ctx.tryRestorePass(passKey);
  if (cached?.contentOutput) {
    return {
      entry,
      js: cached.contentOutput.jsRels.map((r) => join(config.outDir, r)),
      css: cached.contentOutput.cssRels.map((r) => join(config.outDir, r)),
      assets: cached.contentOutput.assetRels.map((r) => join(config.outDir, r)),
    };
  }
  const t0 = performance.now();
  const deps = new Set<string>([resolve(entry.inputPath)]);
  const contentOutDir = isEsmContent
    ? join(config.outDir, "content-scripts", "chunks")
    : join(config.outDir, "content-scripts");
  const usedPublicAssets = new Set<string>();
  const contentPassPlugins =
    effectiveWorld === "MAIN"
      ? mainWorldClientPlugins
      : [
          createExtensionAssetsPlugin(config.rootDir, usedPublicAssets),
          ...basePluginsNoAssets,
          createRpcPlugin("client"),
        ];
  state.pluginReport.push({
    pass: passKey,
    backend: "bun",
    plugins: contentPassPlugins.map((p) => p.name),
  });

  const result = await Bun.build({
    metafile: true,
    entrypoints: [entry.inputPath],
    outdir: contentOutDir,
    publicPath: isEsmContent ? "/content-scripts/chunks/" : "/content-scripts/",
    target: "browser",
    format: isEsmContent ? "esm" : "iife",
    splitting: false,
    minify: config.minify,
    ...(config.dropConsole ? { drop: ["console"] } : {}),
    sourcemap: config.sourcemap,
    external: config.external,
    ...svelteConditions(config.rootDir),
    reactCompiler: config.reactCompiler,
    plugins: filterPluginsForFormat(
      [createDepTrackerPlugin(deps), ...contentPassPlugins],
      isEsmContent ? "esm" : "iife",
      "content",
    ),
    naming: {
      entry: config.hashContentScripts ? `${entry.name}-[hash].[ext]` : `${entry.name}.[ext]`,
      asset: `${entry.name}-[name]-[hash].[ext]`,
    },
    define: {
      ...envDefine,
      "import.meta.env.ENTRYPOINT": JSON.stringify(entry.name),
    },
  });

  if (!result.success) {
    throw new Error(`Content script build (${entry.name}) failed:\n${formatBuildLogs(result.logs)}`);
  }
  state.contentSizes.push(...outputsFromMetafile(result.metafile));

  const js: string[] = [];
  const css: string[] = [];
  const assets: string[] = [];
  const jsOutputs: string[] = [];
  for (const out of result.outputs) {
    state.emittedOutputs.push(out.path);
    if (out.path.endsWith(".wasm")) state.hasWasm = true;
    if (out.path.endsWith(".js")) {
      jsOutputs.push(out.path);
      if (isEsmContent) {
        assets.push(out.path);
      } else {
        js.push(out.path);
      }
    } else if (out.path.endsWith(".css")) {
      css.push(out.path);
    } else {
      assets.push(out.path);
    }
  }

  if (!isEsmContent) {
    await sanitizeIifeImportMeta(jsOutputs, envObj);
  }

  if (isEsmContent) {
    const loaderPath = join(config.outDir, "content-scripts", `${entry.name}.js`);
    const targetChunk = `content-scripts/chunks/${entry.name}.js`;
    await Bun.write(
      loaderPath,
      `(() => {\n  const api = globalThis.browser ?? globalThis.chrome;\n  import(api.runtime.getURL(${JSON.stringify(targetChunk)}));\n})();\n`,
    );
    state.emittedOutputs.push(loaderPath);
    js.push(loaderPath);
  }

  for (const rel of usedPublicAssets) {
    assets.push(join(config.outDir, rel));
  }

  state.passTimings[passKey] = Math.round((performance.now() - t0) * 100) / 100;
  const rels = [...js, ...css, ...assets]
    .filter((p) => p.startsWith(config.outDir))
    .map((p) => relative(config.outDir, p).replaceAll("\\", "/"));
  ctx.passCache?.set(passKey, {
    deps,
    relOutputs: rels,
    contentOutput: {
      jsRels: js.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
      cssRels: css.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
      assetRels: assets.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
    },
    hasWasm: result.outputs.some((o) => o.path.endsWith(".wasm")),
  });

  return { entry, js, css, assets };
}

export async function runBatchedClassicContentPass(
  ctx: BuildPassContext,
  plugins: Pick<ContentPassPlugins, "basePluginsNoAssets">,
  batchable: DiscoveredEntrypoint[],
): Promise<BuiltContentOutput[]> {
  const { config, state, envDefine, envObj } = ctx;
  const { basePluginsNoAssets } = plugins;
  if (batchable.length === 0) return [];
  const t0 = performance.now();
  const contentOutDir = join(config.outDir, "content-scripts");
  const sharedPublicAssets = new Set<string>();
  const batchPlugins = [
    createExtensionAssetsPlugin(config.rootDir, sharedPublicAssets),
    ...basePluginsNoAssets,
    createRpcPlugin("client"),
  ];
  state.pluginReport.push({
    pass: `content-batch(${batchable.length})`,
    backend: "bun",
    plugins: batchPlugins.map((p) => p.name),
  });
  const result = await Bun.build({
    metafile: true,
    entrypoints: batchable.map((e) => e.inputPath),
    outdir: contentOutDir,
    publicPath: "/content-scripts/",
    target: "browser",
    format: "iife",
    splitting: false,
    minify: config.minify,
    ...(config.dropConsole ? { drop: ["console"] } : {}),
    sourcemap: config.sourcemap,
    external: config.external,
    ...svelteConditions(config.rootDir),
    reactCompiler: config.reactCompiler,
    plugins: filterPluginsForFormat(batchPlugins, "iife", "content"),
    naming: {
      entry: "[name].[ext]",
      asset: "[name]-[hash].[ext]",
    },
    define: envDefine,
  });
  if (!result.success) {
    throw new Error(`Batched content script build failed:\n${formatBuildLogs(result.logs)}`);
  }
  // The batch names its outputs after the source file; the entry's name is what the manifest lists.
  {
    const stemToName = new Map(batchable.map((e) => [basename(e.inputPath).replace(/\.[^.]+$/, ""), e.name]));
    state.contentSizes.push(
      ...outputsFromMetafile(result.metafile).map((o) => {
        const stem = o.file.replace(/\.js$/, "");
        const name = stemToName.get(stem);
        return name ? { ...o, file: `${name}.js` } : o;
      }),
    );
  }
  const byStem = new Map(
    batchable.map((e) => [basename(e.inputPath).replace(/\.[^.]+$/, ""), e]),
  );
  const perEntry = new Map<string, BuiltContentOutput>();
  for (const e of batchable) {
    perEntry.set(e.name, { entry: e, js: [], css: [], assets: [] });
  }
  const jsOutputs: string[] = [];
  const sharedAssets: string[] = [];
  for (const out of result.outputs) {
    if (out.path.endsWith(".wasm")) state.hasWasm = true;
    const outBase = basename(out.path);
    if (out.path.endsWith(".js")) {
      const stem = outBase.replace(/\.js$/, "");
      const matched = byStem.get(stem);
      const finalPath = matched ? join(contentOutDir, `${matched.name}.js`) : out.path;
      if (matched && out.path !== finalPath) {
        await rename(out.path, finalPath);
      }
      state.emittedOutputs.push(finalPath);
      jsOutputs.push(finalPath);
      if (matched) perEntry.get(matched.name)!.js.push(finalPath);
    } else if (out.path.endsWith(".css")) {
      const stem = outBase.replace(/\.css$/, "");
      const matched = byStem.get(stem);
      const finalPath = matched ? join(contentOutDir, `${matched.name}.css`) : out.path;
      if (matched && out.path !== finalPath) {
        await rename(out.path, finalPath);
      }
      state.emittedOutputs.push(finalPath);
      if (matched) perEntry.get(matched.name)!.css.push(finalPath);
    } else {
      state.emittedOutputs.push(out.path);
      sharedAssets.push(out.path);
    }
  }
  await sanitizeIifeImportMeta(jsOutputs, envObj);
  for (const rel of sharedPublicAssets) {
    sharedAssets.push(join(config.outDir, rel));
  }
  if (sharedAssets.length > 0) {
    for (const item of perEntry.values()) item.assets.push(...sharedAssets);
  }
  state.passTimings[`content-batch(${batchable.length})`] = Math.round((performance.now() - t0) * 100) / 100;
  return [...perEntry.values()];
}

/**
 * Plain classic content scripts (no ESM, not MAIN world, unique file name, no `import.meta.env.ENTRYPOINT`) are
 * built together in one batch; everything else is built one by one. A batch of one is not a batch. With a warm
 * pass cache nothing is batched, so each script can be restored on its own.
 */
export async function partitionContentEntries(
  entries: DiscoveredEntrypoint[],
  manifestVersion: 2 | 3,
  canUsePassCache: boolean,
): Promise<{ batchableIsolated: DiscoveredEntrypoint[]; individualContent: DiscoveredEntrypoint[] }> {
  const batchableIsolated: DiscoveredEntrypoint[] = [];
  const individualContent: DiscoveredEntrypoint[] = [];
  if (entries.length > 1 && !canUsePassCache) {
    const seenStems = new Set<string>();
    for (const entry of entries) {
      const effectiveWorld = manifestVersion === 2 ? undefined : entry.world;
      const stem = basename(entry.inputPath).replace(/\.[^.]+$/, "");
      const code = await Bun.file(entry.inputPath).text().catch(() => "");
      if (
        entry.format !== "esm" &&
        effectiveWorld !== "MAIN" &&
        stem !== "index" &&
        !seenStems.has(stem) &&
        !code.includes("import.meta.env.ENTRYPOINT")
      ) {
        seenStems.add(stem);
        batchableIsolated.push(entry);
      } else {
        individualContent.push(entry);
      }
    }
    if (batchableIsolated.length === 1) {
      individualContent.push(batchableIsolated.pop()!);
    }
  } else {
    individualContent.push(...entries);
  }
  return { batchableIsolated, individualContent };
}
