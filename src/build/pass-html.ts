// HTML UI pass: popup, options, side panel, new tab, devtools, sandbox, offscreen and unlisted pages.
// Split out of build.ts.
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createExtensionAssetsPlugin } from "./bundler-plugins";
import { finishSharedEsmContent } from "./esm-content";
import type { BuiltContentOutput } from "./manifest";
import type { BuildSessionCache } from "./index";
import type { BuildPassContext } from "./pass-context";
import { outputsFromMetafile } from "./size";
import {
  createDepTrackerPlugin,
  detectBrowserEnvBranching,
  filterPluginsForFormat,
  formatBuildLogs,
  svelteConditions,
} from "./util";
import type { DiscoveredEntrypoint, ExtkitPlugin } from "../types";

export interface HtmlPassInput {
  entries: DiscoveredEntrypoint[];
  /** ESM content scripts built in this same build, so they share chunks with the pages (see build-esm-content.ts). */
  esmContent?: DiscoveredEntrypoint[];
  plugins: ExtkitPlugin[];
  /** True when a `wxt.config.*` exists: `popup/index.html` is flattened to `popup.html`. */
  isWxtCompat: boolean;
  devReloadPort: number | undefined;
  finalOutDir: string;
  changedAbsList: string[];
  crossBrowserKey: string;
  cache: BuildSessionCache | undefined;
}

export async function runHtmlPass(ctx: BuildPassContext, input: HtmlPassInput): Promise<BuiltContentOutput[]> {
  const { config, state, envDefine, buildRootDir } = ctx;
  const { htmlFiles, unlistedHtmlFiles } = state;
  const { entries: htmlEntries, plugins: basePlugins, isWxtCompat, devReloadPort } = input;
  const esmContent = input.esmContent ?? [];
  const shared = esmContent.length > 0;
  const usedPublicAssets = new Set<string>();
  // The content scripts' public assets are tracked so the ones they use can be made web-accessible.
  const clientPlugins = shared
    ? [createExtensionAssetsPlugin(config.rootDir, usedPublicAssets), ...basePlugins.filter((p) => p.name !== "extkit-extension-assets")]
    : basePlugins;
  const buildEntries = [...htmlEntries, ...esmContent];
  const htmlEntryByRelPath = new Map(
    htmlEntries.map((e) => [relative(buildRootDir, e.inputPath).replaceAll("\\", "/"), e]),
  );
  if (buildEntries.length === 0) return [];
  // A build that includes content scripts is not restored from the pass cache: the cache holds pages, not their loaders.
  let cached = shared ? undefined : await ctx.tryRestorePass("html");
  let sourceDir = input.finalOutDir;
  if (!cached && !shared && input.changedAbsList.length === 0 && input.cache?.crossBrowserHtml?.key === input.crossBrowserKey) {
    // The whole project folder, not only srcDir: a helper or a shared package outside it can read the browser too.
    const scanDir = config.rootDir;
    let hasBranching = input.cache.hasBrowserBranchingByDir?.get(scanDir);
    if (hasBranching === undefined) {
      hasBranching = await detectBrowserEnvBranching(scanDir);
      (input.cache.hasBrowserBranchingByDir ??= new Map()).set(scanDir, hasBranching);
    }
    if (!hasBranching) {
      const xb = input.cache.crossBrowserHtml;
      if (xb.record.relOutputs.every((rel) => existsSync(join(xb.outDir, rel)))) {
        for (const rel of xb.record.relOutputs) {
          const dest = join(config.outDir, rel);
          await mkdir(dirname(dest), { recursive: true });
          await copyFile(join(xb.outDir, rel), dest);
          state.emittedOutputs.push(dest);
        }
        cached = xb.record;
        sourceDir = xb.outDir;
        if (xb.record.hasWasm) state.hasWasm = true;
      }
    }
  }
  if (cached) {
    for (const [k, rel] of Object.entries(cached.htmlFiles ?? {})) {
      htmlFiles[k as keyof typeof htmlFiles] = join(config.outDir, rel);
    }
    for (const rel of cached.unlistedHtmlRels ?? []) {
      unlistedHtmlFiles.push(join(config.outDir, rel));
    }
    void sourceDir;
    return [];
  }
  const t0 = performance.now();
  const deps = new Set<string>(buildEntries.map((e) => resolve(e.inputPath)));
  state.pluginReport.push({
    pass: "html",
    backend: "bun",
    plugins: clientPlugins.map((p) => p.name),
  });
  const keepDirOf = (entries: typeof htmlEntries) =>
    entries.every((e) => resolve(e.inputPath).startsWith(resolve(buildRootDir)));
  const buildHtmlBatch = (entries: typeof htmlEntries) => {
    const allInBuildRoot = keepDirOf(entries);
    return Bun.build({
      metafile: true,
      entrypoints: entries.map((e) => e.inputPath),
      root: allInBuildRoot ? buildRootDir : config.rootDir,
      outdir: config.outDir,
      publicPath: "/",
      target: "browser",
      format: "esm",
      splitting: true,
      ...(devReloadPort ? {} : { minChunkSize: 16 * 1024 }),
      minify: config.minify,
      ...(config.dropConsole ? { drop: ["console"] } : {}),
      sourcemap: config.sourcemap,
      external: config.external,
      ...svelteConditions(config.rootDir),
      reactCompiler: config.reactCompiler,
      plugins: filterPluginsForFormat([createDepTrackerPlugin(deps), ...clientPlugins], "esm", "html"),
      naming: {
        entry: allInBuildRoot ? "[dir]/[name].[ext]" : "[name].[ext]",
        // Hashed in dev too: two modules with the same file name (locales/ar.json and locales/background/ar.json, several index.ts) would share one output path.
        chunk: "chunks/[name]-[hash].[ext]",
        asset: "assets/[name]-[hash].[ext]",
      },
      define: {
        ...envDefine,
        "import.meta.env.ENTRYPOINT": JSON.stringify(entries[0]?.name ?? "ui"),
      },
    });
  };

  let allOutputs: Bun.BuildArtifact[] = [];
  let builtAlone = false; // an output name was taken, so every entry was built by itself
  try {
    const result = await buildHtmlBatch(buildEntries);
    if (!result.success) {
      throw new Error(`HTML UI build failed:\n${formatBuildLogs(result.logs)}`);
    }
    allOutputs = result.outputs;
    state.pageSizes.push(...outputsFromMetafile(result.metafile));
  } catch (err) {
    const errList =
      err && typeof err === "object" && Array.isArray((err as { errors?: unknown[] }).errors)
        ? (err as { errors: unknown[] }).errors.map((e) => (e instanceof Error ? e.message : String(e))).join("\n")
        : String(err);
    if (buildEntries.length > 1 && /Multiple files share the same output path/i.test(`${String(err)}\n${errList}`)) {
      builtAlone = true;
      for (const single of buildEntries) {
        const singleRes = await buildHtmlBatch([single]);
        if (!singleRes.success) {
          throw new Error(`HTML UI build failed:\n${formatBuildLogs(singleRes.logs)}`, { cause: err });
        }
        allOutputs.push(...singleRes.outputs);
        state.pageSizes.push(...outputsFromMetafile(singleRes.metafile));
      }
    } else {
      throw err;
    }
  }

  for (const out of allOutputs) {
    if (out.path.endsWith(".wasm")) state.hasWasm = true;
    if (out.kind === "entry-point") {
      let finalPath = out.path;
      const norm = out.path.replaceAll("\\", "/");
      const base = basename(norm);
      const relOut = relative(config.outDir, out.path).replaceAll("\\", "/");
      const matchedEntry = htmlEntryByRelPath.get(relOut);
      const dirIndexMatch = isWxtCompat ? relOut.match(/^([^/]+)\/index\.html$/) : null;
      if (dirIndexMatch) {
        const flatPath = join(config.outDir, `${dirIndexMatch[1]}.html`);
        await Bun.write(flatPath, await out.text());
        await rm(out.path, { force: true });
        try {
          await rm(dirname(out.path));
        } catch { /* ignore */ }
        finalPath = flatPath;
      }
      state.emittedOutputs.push(finalPath);
      if (
        matchedEntry &&
        (matchedEntry.kind === "popup" ||
          matchedEntry.kind === "options" ||
          matchedEntry.kind === "sidepanel" ||
          matchedEntry.kind === "newtab" ||
          matchedEntry.kind === "devtools" ||
          matchedEntry.kind === "sandbox" ||
          matchedEntry.kind === "offscreen")
      ) {
        htmlFiles[matchedEntry.kind] = finalPath;
      } else if (base === "popup.html" || norm.endsWith("/popup/index.html")) {
        htmlFiles.popup = finalPath;
      } else if (base === "options.html" || norm.endsWith("/options/index.html")) {
        htmlFiles.options = finalPath;
      } else if (base === "sidepanel.html" || norm.endsWith("/sidepanel/index.html")) {
        htmlFiles.sidepanel = finalPath;
      } else if (base === "newtab.html" || norm.endsWith("/newtab/index.html")) {
        htmlFiles.newtab = finalPath;
      } else if (base === "devtools.html" || norm.endsWith("/devtools/index.html")) {
        htmlFiles.devtools = finalPath;
      } else if (base === "sandbox.html" || norm.endsWith("/sandbox/index.html")) {
        htmlFiles.sandbox = finalPath;
      } else if (base === "offscreen.html" || norm.endsWith("/offscreen/index.html")) {
        htmlFiles.offscreen = finalPath;
      } else if (base.endsWith(".html")) {
        unlistedHtmlFiles.push(finalPath);
      }
    } else {
      state.emittedOutputs.push(out.path);
    }
  }
  state.passTimings["html"] = Math.round((performance.now() - t0) * 100) / 100;
  const htmlRelMap: Record<string, string> = {};
  for (const [k, abs] of Object.entries(htmlFiles)) {
    if (abs) htmlRelMap[k] = relative(config.outDir, abs).replaceAll("\\", "/");
  }
  if (shared) {
    // Built one by one, every script has its own copy of what it uses; still correct.
    return finishSharedEsmContent({
      config,
      entries: esmContent,
      outputs: allOutputs,
      root: buildRootDir,
      keepDir: (entry) => keepDirOf(builtAlone ? [entry] : buildEntries),
      usedPublicAssets,
      emitted: state.emittedOutputs,
    });
  }
  ctx.passCache?.set("html", {
    deps,
    relOutputs: allOutputs.map((o) => relative(config.outDir, o.path).replaceAll("\\", "/")),
    htmlFiles: htmlRelMap,
    unlistedHtmlRels: unlistedHtmlFiles.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
    hasWasm: allOutputs.some((o) => o.path.endsWith(".wasm")),
  });
  return [];
}
