import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { readDirSorted } from "../util/sorted-fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { loadConfig, createExtkitLogger, type LoadConfigOverrides } from "../config";
import { discoverEntrypoints } from "./entrypoints";
import type { loadAutoFrameworkPlugins, loadBunTailwindPlugin } from "../frameworks";
import { parsePlasmoTargetSpec } from "../compat/plasmo";
import { buildWithViteFallback } from "../compat/vite-fallback";
import { explainManifestPermissions } from "./manifest";
import type { BuildFinding, BuildResult } from "../types";
import { injectDevClients, writeAssetsAndManifest } from "./assemble";
import { createPassCache } from "./pass-cache";
import { createBuildPluginSets } from "./plugin-sets";
import { buildQueuedEntries } from "./queued";
import { runBackgroundPass } from "./pass-background";
import { selectSharedEsmContent } from "./esm-content";
import { runHtmlPass as runHtmlPassImpl } from "./pass-html";
import { runUnlistedPass as runUnlistedPassImpl } from "./pass-unlisted";
import { runZeroHtmlPass as runZeroHtmlPassImpl } from "./pass-zero-html";
import {
  partitionContentEntries,
  runBatchedClassicContentPass,
  runContentPass as runContentPassImpl,
} from "./pass-content";
import { createBuildPassState, type BuildPassContext } from "./pass-context";
import { compileDnrRulesets, type DnrRuleResource } from "./dnr";
import { collectEntrypoints, groupEntrypoints } from "./entrypoint-passes";
import { createBuildDefines } from "./env";
import { checkPerformanceBudgets, minifyOutputCss } from "./post";
import { minifyJsWithOxc } from "./minify-oxc";
import { failingFindings, formatBuildFindings, runBuildChecks } from "./checks";
export { compactDirCssSelectors, deduplicateSharedCssChunks } from "./css-post";
export { createDevControlSnippetForTest } from "../dev/snippets";
import { DEFAULT_OUT_ROOT, LEGACY_OUT_ROOT, outDirRoot, withOutDirLock, swapStagedOutDir } from "./out-dir";
import { backupDirFor, buildInfoPath, createBuildInfo, listBuildFiles, readBuildInfo, type BuildChange } from "./build-info";
import { findCaseMismatchImports } from "./case-mismatch";
export { findCaseMismatchImports } from "./case-mismatch";
export type { CaseMismatchFinding } from "./case-mismatch";

export function assertSafeOutDir(outDir: string, rootDir: string, srcDir?: string): void {
  const norm = (p: string) => {
    const abs = resolve(p);
    try {
      return existsSync(abs) ? realpathSync(abs) : abs;
    } catch {
      return abs;
    }
  };
  const out = norm(outDir);
  const root = norm(rootDir);
  const src = srcDir ? norm(srcDir) : root;
  const fsRoot = resolve(out, "/");
  if (out === fsRoot || out === root || out === src) {
    throw new Error(`Refusing to delete protected directory as outDir: ${out}`);
  }
  if (root.startsWith(out + sep) || src.startsWith(out + sep)) {
    throw new Error(`Refusing to delete ancestor directory as outDir: ${out}`);
  }
  // Every build replaces the whole outDir. A config is data a project brings along (`"outDir": ".git"`, `"~/Documents"`),
  // so only an empty folder or an earlier extension build (it has a manifest.json) is replaced.
  if (existsSync(out)) {
    const stat = statSync(out);
    if (!stat.isDirectory()) throw new Error(`Refusing to use "${out}" as outDir: it is a file, not a folder.`);
    const leftovers = readdirSync(out).filter((name) => !HARMLESS_ENTRIES.has(name));
    if (leftovers.length > 0 && !existsSync(join(out, "manifest.json"))) {
      throw new Error(
        `Refusing to use "${out}" as outDir: it has files (${leftovers.slice(0, 3).join(", ")}${leftovers.length > 3 ? ", ..." : ""}) and does not look like an extension build (no manifest.json). ` +
          `extkit replaces the whole outDir on every build. Delete it yourself if that is what you want, or set another outDir.`,
      );
    }
  }
}

const notedLegacyRoots = new Set<string>();

/**
 * Earlier versions built into a hidden `.extension/` folder. When a project that now builds into the default `dist/`
 * still has one, say once per run that it is no longer used, so nobody keeps loading a stale build from it.
 */
export function noteLegacyOutDir(rootDir: string, outDir: string): void {
  if (notedLegacyRoots.has(rootDir)) return;
  if (outDirRoot(rootDir, outDir) !== DEFAULT_OUT_ROOT || !existsSync(join(rootDir, LEGACY_OUT_ROOT))) return;
  notedLegacyRoots.add(rootDir);
  console.warn(
    `[extkit] Builds now go to ${DEFAULT_OUT_ROOT}/, not ${LEGACY_OUT_ROOT}/. The ${LEGACY_OUT_ROOT}/ folder is no longer used: delete it, and change ${LEGACY_OUT_ROOT} to ${DEFAULT_OUT_ROOT} in your scripts, CI and .gitignore.`,
  );
}

/** Files that may sit in an otherwise empty outDir without making it look like something else. */
const HARMLESS_ENTRIES = new Set([".gitkeep", ".gitignore", ".DS_Store", "Thumbs.db"]);

export interface CachedPassRecord {
  deps: Set<string>;
  relOutputs: string[];
  backgroundRel?: string | undefined;
  /** The background was built as an ES module; absent in records from before this was kept (treated as a module). */
  backgroundModule?: boolean | undefined;
  backgroundNote?: string | undefined;
  htmlFiles?: Record<string, string>;
  unlistedHtmlRels?: string[];
  unlistedJsRel?: string;
  contentOutput?: { jsRels: string[]; cssRels: string[]; assetRels: string[] };
  hasWasm?: boolean;
}

export interface BuildSessionCache {
  entrypointsByDir?: Map<string, Awaited<ReturnType<typeof discoverEntrypoints>>>;
  tailwindPlugins?: Map<string, Awaited<ReturnType<typeof loadBunTailwindPlugin>>>;
  /** Tailwind class scans kept for the dev session (by folder scanned), so a save reads only the files that changed. */
  tailwindScans?: Map<string, import("../util/tailwind-scan").TailwindScan>;
  autoFrameworks?: Map<string, ReturnType<typeof loadAutoFrameworkPlugins>>;
  passCache?: Map<string, CachedPassRecord>;
  hasBrowserBranchingByDir?: Map<string, boolean>;
  crossBrowserHtml?: { key: string; outDir: string; record: CachedPassRecord };
  /** Check findings already printed in this dev session, so a rebuild only prints what is new. */
  shownFindings?: Set<string>;
}

export function scopePluginToPasses(
  passes: import("../types").BuildPassKind[],
  plugin: import("bun").BunPlugin,
): import("../types").ExtkitPlugin {
  return { ...plugin, passes };
}

export interface BuildOptions extends LoadConfigOverrides {
  devReloadPort?: number;
  /** `wsUrl` of the active dev control bridge; injects the runtime control client. */
  devControlUrl?: string | undefined;
  /** Bridge token; sent as the first WebSocket frame instead of being embedded in the URL. */
  devControlToken?: string | undefined;
  /**
   * Run the build-time checks after the build returns instead of before. The result then has no `findings` and a
   * `checksDone` promise that settles when the checks have run and printed. `extkit dev` uses it so the reload does
   * not wait for them. Checks that would fail a build do not fail a deferred one.
   */
  deferChecks?: boolean | undefined;
  plugins?: import("bun").BunPlugin[];
  sessionCache?: BuildSessionCache;
  changedFile?: string;
  changedFiles?: string[] | undefined;
}


/**
 * Discovers extension packages in a monorepo (`apps/*`, `packages/*`, `extensions/*`, or root)
 * and filters to those impacted by `changedFiles` (rebuilding all if shared root files changed).
 */
export function findAffectedExtensions(
  workspaceRoot: string,
  changedFiles: string[],
): string[] {
  const absRoot = resolve(workspaceRoot);
  const candidates: string[] = [];
  const isExtensionDir = (dir: string) =>
    existsSync(join(dir, "entrypoints")) ||
    existsSync(join(dir, "src", "entrypoints")) ||
    existsSync(join(dir, "extkit.config.ts")) ||
    existsSync(join(dir, "extkit.config.json"));

  if (isExtensionDir(absRoot)) candidates.push(absRoot);
  for (const parent of ["apps", "packages", "extensions"]) {
    const parentDir = join(absRoot, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readDirSorted(parentDir)) {
      if (!entry.isDirectory()) continue;
      const sub = join(parentDir, entry.name);
      if (isExtensionDir(sub)) candidates.push(sub);
    }
  }

  if (changedFiles.length === 0) return [];
  const normChanged = changedFiles.map((f) => resolve(absRoot, f).replaceAll("\\", "/").toLowerCase());
  const sharedRootTouched = normChanged.some((f) => {
    const rel = f.slice(absRoot.replaceAll("\\", "/").toLowerCase().length + 1);
    return rel === "package.json" || rel === "bun.lock" || rel.startsWith("packages/shared/");
  });
  if (sharedRootTouched) return candidates;

  return candidates.filter((dir) => {
    const prefix = dir.replaceAll("\\", "/").toLowerCase() + "/";
    return normChanged.some((f) => f.startsWith(prefix));
  });
}

export async function buildExtension(
  rootDir = process.cwd(),
  options: BuildOptions = {},
): Promise<BuildResult> {
  const started = performance.now();
  const tConfigStart = performance.now();
  let config = await loadConfig(rootDir, {
    browser: options.browser,
    vendorVersion: options.vendorVersion,
    manifestVersion: options.manifestVersion,
    mode: options.devReloadPort ? "development" : options.mode,
    dropConsole: options.dropConsole,
    copyIgnore: options.copyIgnore,
    compileIgnore: options.compileIgnore,
    filterEntrypoints: options.filterEntrypoints,
    debug: options.debug,
    app: options.app,
  });
  const configMs = Math.round((performance.now() - tConfigStart) * 100) / 100;
  const tDiscoverStart = performance.now();
  const cache = options.sessionCache;
  let entrypoints = await collectEntrypoints(config, cache);
  const extkitCtx: import("../types").ExtkitContext = {
    config,
    logger: createExtkitLogger(config),
  };
  await config.hooks["entrypoints:found"]?.(extkitCtx, entrypoints);
  if (config.filterEntrypoints && config.filterEntrypoints.length > 0) {
    const allowed = new Set(config.filterEntrypoints);
    entrypoints = entrypoints.filter((e) => allowed.has(e.name));
  }
  if (config.compileIgnore.length > 0) {
    const compileGlobs = config.compileIgnore.map((p) => new Bun.Glob(p));
    entrypoints = entrypoints.filter((e) => {
      const rel = relative(config.entrypointsDir, e.inputPath).replaceAll("\\", "/");
      return !compileGlobs.some((g) => g.match(rel));
    });
  }
  await config.hooks["entrypoints:resolved"]?.(extkitCtx, entrypoints);
  const caseMismatches = await findCaseMismatchImports(entrypoints.map((e) => e.inputPath));
  for (const cm of caseMismatches) {
    console.warn(
      `[extkit] Case mismatch in ${relative(config.rootDir, cm.file)}: "${cm.specifier}" does not match on-disk "${basename(cm.actualPath)}" (will fail on Linux CI).`,
    );
  }
  const discoverMs = Math.round((performance.now() - tDiscoverStart) * 100) / 100;

  if (entrypoints.length === 0) {
    throw new Error(`No entrypoints found in ${config.entrypointsDir}`);
  }

  await config.hooks["build:before"]?.(config, extkitCtx);

  const finalOutDir = config.outDir;
  assertSafeOutDir(finalOutDir, config.rootDir, config.srcDir);
  noteLegacyOutDir(config.rootDir, finalOutDir);

  return withOutDirLock(finalOutDir, async () => {
    const stageDir = `${finalOutDir}.__extkit_stage_${process.pid}_${Date.now()}`;
    await mkdir(dirname(finalOutDir), { recursive: true });
    await rm(stageDir, { recursive: true, force: true });
    await mkdir(stageDir, { recursive: true });
    config = { ...config, outDir: stageDir };
    try {

  const state = createBuildPassState();
  const { emittedOutputs } = state;
  const { bgEntries, unlistedJsEntries, htmlEntries, zeroHtmlEntries, contentEntries, dnrEntries } =
    groupEntrypoints(entrypoints);
  const { htmlFiles, unlistedHtmlFiles, unlistedJsFiles, pluginReport } = state;
  let passesMs = 0;
  const { passTimings, skippedPasses } = state;
  const { crossBrowserKey, passCache, changedAbsList, canUsePassCache, tryRestorePass } = createPassCache({
    config,
    options,
    cache,
    state,
    finalOutDir,
  });

  if (config.bundler === "vite") {
    pluginReport.push({
      pass: "vite",
      backend: "vite",
      plugins: config.plugins.map((p) => p.name),
    });
    const viteOut = await buildWithViteFallback(config, entrypoints);
    emittedOutputs.push(...viteOut.emittedOutputs);
    state.backgroundFile = viteOut.backgroundFile;
    Object.assign(htmlFiles, viteOut.htmlFiles);
    unlistedHtmlFiles.push(...viteOut.unlistedHtmlFiles);
    unlistedJsFiles.push(...viteOut.unlistedJsFiles);
    state.contentOutputs = viteOut.contentOutputs;
    state.hasWasm = viteOut.hasWasm;
  } else {

  const {
    workerEntries,
    scriptEntries,
    bgPlugins,
    basePlugins,
    basePluginsNoAssets,
    clientPlugins,
    mainWorldClientPlugins,
  } = await createBuildPluginSets(config, options, cache);
  const { envObj, envDefine } = createBuildDefines(config, options.devReloadPort ? "development" : (options.mode ?? "production"));

  // Pass 1A / 1B / 2 / 3: Run independent Bun.build() passes in parallel
  const bgType = config.manifestVersion === 2 ? "classic" : (config.background?.type ?? "auto");
  const buildRootDir = existsSync(config.entrypointsDir) ? config.entrypointsDir : config.srcDir;

  const passCtx: BuildPassContext = {
    config,
    state,
    entrypoints,
    envObj,
    envDefine,
    buildRootDir,
    tryRestorePass,
    passCache,
  };
  const runBgPass = () => runBackgroundPass(passCtx, { entries: bgEntries, plugins: bgPlugins, type: bgType });

  const isWxtCompat =
    ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"].some((f) =>
      existsSync(join(config.rootDir, f)),
    );

  const sharedEsmContent = await selectSharedEsmContent(contentEntries, config.manifestVersion, htmlEntries.length);
  const runHtmlPass = () =>
    runHtmlPassImpl(passCtx, {
      entries: htmlEntries,
      esmContent: sharedEsmContent,
      plugins: clientPlugins,
      isWxtCompat,
      devReloadPort: options.devReloadPort,
      finalOutDir,
      changedAbsList,
      crossBrowserKey,
      cache,
    });


  const runUnlistedPass = (entry: (typeof unlistedJsEntries)[number]) => runUnlistedPassImpl(passCtx, clientPlugins, entry);

  const runZeroHtmlPass = () =>
    runZeroHtmlPassImpl(passCtx, { entries: zeroHtmlEntries, plugins: clientPlugins, devReloadPort: options.devReloadPort });

  const tPassesStart = performance.now();
  const { batchableIsolated, individualContent } = await partitionContentEntries(
    contentEntries.filter((e) => !sharedEsmContent.includes(e)),
    config.manifestVersion,
    canUsePassCache,
  );

  const contentPlugins = { basePluginsNoAssets, mainWorldClientPlugins };
  const runContentPass = (entry: (typeof contentEntries)[number]) => runContentPassImpl(passCtx, contentPlugins, entry);
  const runBatchedClassicContent = () => runBatchedClassicContentPass(passCtx, contentPlugins, batchableIsolated);

  const [, sharedContent, , parallelContent, batchedContent] = await Promise.all([
    runBgPass(),
    runHtmlPass(),
    runZeroHtmlPass(),
    Promise.all(individualContent.map(runContentPass)),
    runBatchedClassicContent(),
    Promise.all(unlistedJsEntries.map(runUnlistedPass)),
  ]);
  // Discovery order, whichever pass built each script. A rebuild splits the scripts into passes differently from the
  // first build (to reuse earlier output), and the manifest order must not follow that: it changes what runs first on a
  // page, and a different manifest makes `dev` reload the whole extension instead of just the content script.
  const discoveryIndex = new Map(contentEntries.map((e, i) => [e.name, i]));
  state.contentOutputs.push(
    ...[...sharedContent, ...parallelContent, ...batchedContent].sort(
      (a, b) => (discoveryIndex.get(a.entry.name) ?? 0) - (discoveryIndex.get(b.entry.name) ?? 0),
    ),
  );
  passesMs = Math.round((performance.now() - tPassesStart) * 100) / 100;

  // Pass 3B / 3C: bundle collected ?worker and ?script entrypoints
  {
    const queued = await buildQueuedEntries({
      outDir: config.outDir,
      workerEntries,
      scriptEntries,
      basePlugins,
      envDefine,
      config,
    });
    emittedOutputs.push(...queued.outputs);
    if (queued.hasWasm) state.hasWasm = true;
  }
  }

  // Pass 4: Compile typed DNR rulesets (*.dnr.ts) into static JSON rulesets
  const dnrRuleResources: DnrRuleResource[] = [];
  if (dnrEntries.length > 0) {
    const compiled = await compileDnrRulesets(dnrEntries, config.outDir);
    emittedOutputs.push(...compiled.outputs);
    dnrRuleResources.push(...compiled.resources);
  }

  await injectDevClients({ config, options, state });

  const { manifest, assetsAndIconsMs, manifestMs } = await writeAssetsAndManifest({
    config,
    options,
    state,
    stageDir,
    dnrRuleResources,
    extkitCtx,
  });

  const stagedOutputs = [...new Set(emittedOutputs)];
  if (config.manifestVersion === 3 && config.minify) {
    await minifyOutputCss(config.rootDir, stageDir, stagedOutputs);
  }
  // A second minify pass over the finished JS. Source maps would point at the old code, so a build that writes them keeps Bun's output.
  let minifyMs: number | undefined;
  if (config.minify && config.minifier === "oxc") {
    if (config.sourcemap !== "none") {
      console.warn(`[extkit] minifier: "oxc" is skipped while sourcemap is "${config.sourcemap}", because the maps would no longer match.`);
    } else {
      const oxc = await minifyJsWithOxc(config.rootDir, stagedOutputs);
      minifyMs = oxc.ms;
      for (const s of oxc.skipped) {
        if (s.reason !== "not smaller") console.warn(`[extkit] minifier: "oxc" left ${s.file.slice(stageDir.length + 1)} as Bun wrote it (${s.reason}).`);
      }
    }
  }
  const budgets = config.performance?.budgets;
  if (budgets && !options.devReloadPort) {
    checkPerformanceBudgets(budgets, stageDir, stagedOutputs);
  }

  const tSwapStart = performance.now();
  // A record of production builds, and what changed since the one before. Dev rebuilds on every save, so it skips this.
  const keepRecord = !options.devReloadPort;
  const filesBefore = keepRecord ? await listBuildFiles(finalOutDir) : {};
  const infoBefore = keepRecord ? await readBuildInfo(finalOutDir) : undefined;
  // The build that was there stays on hand until the checks pass: a failing check puts it back instead of leaving a rejected build in place.
  const previousAs = keepRecord ? (config.keepPreviousBuild ? backupDirFor(finalOutDir) : `${finalOutDir}.__extkit_good_${process.pid}`) : undefined;
  await swapStagedOutDir(stageDir, finalOutDir, previousAs);
  let sincePrevious: BuildChange | undefined;
  if (keepRecord) {
    try {
      const info = await createBuildInfo({
        rootDir: config.rootDir,
        outDir: finalOutDir,
        before: filesBefore,
        previous: infoBefore,
        browser: config.browser,
        manifestVersion: config.manifestVersion,
        version: String((manifest as { version?: unknown }).version ?? ""),
        mode: config.mode,
      });
      sincePrevious = info.sincePrevious;
      await Bun.write(buildInfoPath(finalOutDir), `${JSON.stringify(info, null, 2)}\n`);
    } catch (e) {
      console.warn(`[extkit] Could not write the build record: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const swapMs = Math.round((performance.now() - tSwapStart) * 100) / 100;
  const htmlRec = passCache?.get("html");
  if (cache && htmlRec && cache.crossBrowserHtml?.key !== crossBrowserKey) {
    cache.crossBrowserHtml = { key: crossBrowserKey, outDir: finalOutDir, record: htmlRec };
  }
  config = { ...config, outDir: finalOutDir };
  const finalOutputs = stagedOutputs.map((p) =>
    p.startsWith(stageDir) ? finalOutDir + p.slice(stageDir.length) : p,
  );
  const manifestPath = join(finalOutDir, "manifest.json");

  const permissionSources = explainManifestPermissions(manifest, {
    configPermissions: Array.isArray(config.manifest.permissions)
      ? (config.manifest.permissions as string[])
      : [],
    hasSidepanel: Boolean(htmlFiles.sidepanel),
    hasOffscreen: Boolean(htmlFiles.offscreen),
    hasDnr: dnrRuleResources.length > 0,
    isDevContent: Boolean(options.devReloadPort) && state.contentOutputs.length > 0,
  });

  const checkInput = { config, entrypoints, manifestPath, contentSizes: state.contentSizes, backgroundSizes: state.backgroundSizes, pageSizes: state.pageSizes };
  const shown = options.sessionCache ? (options.sessionCache.shownFindings ??= new Set()) : undefined;
  const runChecks = async (): Promise<{ findings: BuildFinding[]; checksMs: number }> => {
    const checksStart = performance.now();
    const found = await runBuildChecks(checkInput);
    const ms = Math.round((performance.now() - checksStart) * 100) / 100;
    // `suppressWarnings` keeps its meaning: warn-level findings stay in the result but are not printed.
    const printable = config.suppressWarnings ? found.filter((f) => f.level !== "warn") : found;
    const report = formatBuildFindings(`${config.browser}-mv${config.manifestVersion}`, printable, shown);
    if (report) console.warn(report);
    const failing = failingFindings(found, config.checks);
    // A running dev server keeps going: the findings are printed, and the next save rebuilds.
    if (failing.length > 0 && !options.devReloadPort) {
      // The findings ride on the error, so a caller (`extkit loop`) can list them without parsing the message.
      throw Object.assign(
        new Error(
          `[extkit] ${failing.length} check${failing.length === 1 ? "" : "s"} failed:\n${failing
            .map((f) => `  ${f.code}: ${f.message}${f.fix ? `\n    fix: ${f.fix}` : ""}`)
            .join("\n")}\nTo build anyway, set checks.failOn: [] in extkit.config.`,
        ),
        { findings: failing },
      );
    }
    return { findings: found, checksMs: ms };
  };
  const deferred = Boolean(options.deferChecks && options.devReloadPort);
  let checked: Awaited<ReturnType<typeof runChecks>> | undefined;
  if (!deferred) {
    try {
      checked = await runChecks();
    } catch (err) {
      if (previousAs && existsSync(previousAs)) {
        await rm(finalOutDir, { recursive: true, force: true }).catch(() => {});
        await rename(previousAs, finalOutDir).catch(() => {});
      }
      throw err;
    }
    if (previousAs && !config.keepPreviousBuild) await rm(previousAs, { recursive: true, force: true }).catch(() => {});
  }
  const findings = checked?.findings ?? [];
  const checksMs = checked?.checksMs ?? 0;

  const buildResult: BuildResult = {
    browser: config.browser,
    outDir: finalOutDir,
    manifestPath,
    entrypoints,
    outputs: finalOutputs,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    ...(sincePrevious ? { sincePrevious } : {}),
    ...(state.backgroundNote ? { background: state.backgroundNote } : {}),
    pluginReport,
    permissionSources,
    findings,
    stageTimings: {
      checksMs,
      configMs,
      discoverMs,
      passesMs: config.bundler === "vite" ? 0 : passesMs,
      assetsAndIconsMs,
      manifestMs,
      swapMs,
      ...(minifyMs === undefined ? {} : { minifyMs }),
      passes: passTimings,
      skippedPasses,
      affectedPasses: state.affectedPasses,
    },
  };
  if (deferred) {
    buildResult.checksDone = runChecks().then(
      (r) => {
        buildResult.findings = r.findings;
        if (buildResult.stageTimings) buildResult.stageTimings.checksMs = r.checksMs;
        return r.findings;
      },
      (err: unknown) => {
        console.warn(`[extkit] build checks could not run: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      },
    );
  }

  await config.hooks["build:done"]?.(buildResult, extkitCtx);

  return buildResult;
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

/**
 * Builds an extension across a multi-target matrix (`targets` such as
 * `["chrome-mv3", "firefox-mv2", "edge-mv3"]`) from `options.targets` or `config.targets`,
 * sharing a `BuildSessionCache` across targets.
 */
export async function buildTargets(
  rootDir = process.cwd(),
  options: BuildOptions & { targets?: string[] } = {},
): Promise<BuildResult[]> {
  const cfg = await loadConfig(rootDir, {
    browser: options.browser,
    vendorVersion: options.vendorVersion,
    manifestVersion: options.manifestVersion,
    mode: options.mode,
    app: options.app,
  });
  const specs = options.targets && options.targets.length > 0 ? options.targets : cfg.targets;
  const sessionCache: BuildSessionCache = options.sessionCache ?? {
    entrypointsByDir: new Map(),
    tailwindPlugins: new Map(),
    autoFrameworks: new Map(),
  };

  if (!specs || specs.length === 0) {
    return [await buildExtension(rootDir, { ...options, sessionCache })];
  }

  const results: BuildResult[] = [];
  for (const spec of specs) {
    const parsed = parsePlasmoTargetSpec(spec);
    if (!parsed) {
      throw new Error(
        `Invalid target "${spec}". Expected e.g. "chrome-mv3", "firefox-mv2", "edge-mv3", "safari-mv3", "opera-mv3".`,
      );
    }
    results.push(
      await buildExtension(rootDir, {
        ...options,
        browser: parsed.browser,
        manifestVersion: parsed.manifestVersion ?? options.manifestVersion,
        sessionCache,
      }),
    );
  }
  return results;
}
