import { unknownConfigKeyWarnings } from "./config-keys";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { evaluateCjsBundle } from "./util/eval-bundle";
import { DEFAULT_OUT_ROOT } from "./build/out-dir";
import { isPlasmoProject, readPlasmoPackageManifest, readPlasmoTargets } from "./compat/plasmo";
import { runModules } from "./modules";
import { resolveRuntimeModule } from "./util/runtime-resolve";
import { readWxtConfigFallback } from "./migrate/wxt-migrate";
import type {
  ExtkitConfig,
  BrowserTarget,
  BuildMode,
  ManifestVersion,
  ResolvedExtkitConfig,
} from "./types";

const CONFIG_FILES = [
  "extkit.config.ts",
  "extkit.config.js",
  "extkit.config.mjs",
  "extkit.config.cjs",
  "extkit.config.mts",
  "extkit.config.cts",
  "extkit.config.jsonc",
  "extkit.config.json",
  "extkit.config.toml",
] as const;

export function defineConfig(config: ExtkitConfig): ExtkitConfig {
  return config;
}

export { defineExtkitModule } from "./modules";

export interface LoadConfigOverrides {
  browser?: BrowserTarget | undefined;
  vendorVersion?: string | undefined;
  manifestVersion?: ManifestVersion | undefined;
  mode?: BuildMode | undefined;
  dropConsole?: boolean | undefined;
  copyIgnore?: string[] | undefined;
  compileIgnore?: string[] | undefined;
  filterEntrypoints?: string[] | undefined;
  debug?: boolean | undefined;
}

export async function saveProjectDefaults(
  rootDir: string,
  defaults: Partial<Pick<ExtkitConfig, "browser" | "manifestVersion" | "vendorVersion" | "dropConsole" | "copyIgnore" | "compileIgnore">>,
): Promise<string> {
  const rcPath = join(resolve(rootDir), ".extkitrc.json");
  let existing: Record<string, unknown> = {};
  if (existsSync(rcPath)) {
    try {
      existing = Bun.JSONC.parse(await Bun.file(rcPath).text()) as Record<string, unknown>;
    } catch { /* ignore */ }
  }
  const merged = { ...existing };
  for (const [k, v] of Object.entries(defaults)) {
    if (v !== undefined) merged[k] = v;
  }
  await Bun.write(rcPath, JSON.stringify(merged, null, 2) + "\n");
  return rcPath;
}

export async function loadConfig(
  rootDir = process.cwd(),
  overrides: LoadConfigOverrides = {},
): Promise<ResolvedExtkitConfig> {
  const absRoot = resolve(rootDir);
  const mode: BuildMode = overrides.mode ?? "production";
  if (process.env["NODE_ENV"] === undefined) {
    process.env["NODE_ENV"] = mode;
  }
  let rcDefaults: Partial<ExtkitConfig> = {};
  const rcPath = join(absRoot, ".extkitrc.json");
  if (existsSync(rcPath)) {
    try {
      rcDefaults = Bun.JSONC.parse(await Bun.file(rcPath).text()) as Partial<ExtkitConfig>;
    } catch (err) {
      // A broken file is reported, not skipped as if it were empty.
      console.warn(`[extkit] Warning: .extkitrc.json is not valid JSON, so its defaults were ignored (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  let userConfig: ExtkitConfig = {};

  let foundConfig = false;
  for (const file of CONFIG_FILES) {
    const fullPath = join(absRoot, file);
    const bunFile = Bun.file(fullPath);
    if (!(await bunFile.exists())) continue;
    foundConfig = true;

    if (file.endsWith(".jsonc") || file.endsWith(".json")) {
      userConfig = Bun.JSONC.parse(await bunFile.text()) as ExtkitConfig;
    } else if (file.endsWith(".toml")) {
      userConfig = Bun.TOML.parse(await bunFile.text()) as ExtkitConfig;
    } else {
      const req = createRequire(import.meta.url);
      const rootPrefix = absRoot.replaceAll("\\", "/").toLowerCase() + "/";
      for (const cacheKey of Object.keys(req.cache)) {
        const norm = cacheKey.replaceAll("\\", "/").toLowerCase();
        if (norm.startsWith(rootPrefix) && !norm.includes("/node_modules/")) {
          try {
            delete req.cache[cacheKey];
          } catch { /* ignore */ }
        }
      }
      try {
        delete req.cache[fullPath];
      } catch { /* ignore */ }
      let mod: unknown;
      try {
        mod = req(fullPath);
      } catch (err) {
        if (/async module/i.test(String(err)) && /unsupported|await import/i.test(String(err))) {
          // A config with top-level await cannot be required; import() waits for it. The query keeps a reload from reusing the earlier module.
          mod = await import(`${pathToFileURL(fullPath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`);
        } else if (/Cannot find (?:module|package) ['"](?:extkit|extkitjs)/.test(String(err))) {
          const built = await Bun.build({
            entrypoints: [fullPath],
            target: "bun",
            format: "cjs",
            plugins: [
              {
                name: "extkit-config-self",
                setup(b) {
                  b.onResolve({ filter: /^(?:extkit|extkitjs)(\/.*)?$/ }, (a) => {
                    const specifier = a.path.startsWith("extkitjs") ? "extkitjs" : "extkit";
                    const sub =
                      a.path === specifier ? "index" : a.path.slice(specifier.length + 1);
                    return { path: resolveRuntimeModule(sub === "test" ? "testing" : sub) };
                  });
                },
              },
            ],
          });
          if (!built.success || !built.outputs[0]) throw err;
          const js = await built.outputs[0].text();
          mod = evaluateCjsBundle(js, fullPath, req);
        } else {
          // A syntax or import error in the config: say which file it is.
          const message = err instanceof Error ? err.message : String(err);
          throw new Error(`Could not load ${file}: ${message}`, { cause: err });
        }
      }
      let exported: unknown = (mod as { default?: unknown } | null | undefined)?.default ?? mod;
      // `export default () => ({ ... })` or an async one (the shape WXT configs take): called with the build environment.
      if (typeof exported === "function") {
        exported = await (exported as (env: Record<string, unknown>) => unknown)({ command: "build", mode });
      }
      if (exported === null || typeof exported !== "object" || Array.isArray(exported)) {
        throw new Error(`${file} must export a config object (or a function that returns one), but it exports ${exported === null ? "null" : Array.isArray(exported) ? "an array" : typeof exported}.`);
      }
      userConfig = exported as ExtkitConfig;
    }
    // JSON and TOML files too: a misspelled option would otherwise be ignored without a word.
    for (const line of unknownConfigKeyWarnings(userConfig, file)) console.warn(line);
    break;
  }

  if (!foundConfig) {
    const wxtFallback = await readWxtConfigFallback(absRoot);
    if (wxtFallback) userConfig = wxtFallback;
  }

  const effectiveConfig: ExtkitConfig = { ...rcDefaults, ...userConfig };
  const browser = overrides.browser ?? effectiveConfig.browser ?? "chrome";
  if (!new Set(["chrome", "firefox", "firefox-android", "safari", "edge", "opera", "ladybird"]).has(browser)) {
    throw new Error(
      `Invalid extkit config "browser": ${JSON.stringify(browser)}. Expected: chrome, firefox, firefox-android, safari, edge, opera, ladybird.`,
    );
  }
  const vendorVersion = overrides.vendorVersion ?? effectiveConfig.vendorVersion;
  const manifestVersion = overrides.manifestVersion ?? effectiveConfig.manifestVersion ?? 3;
  if (manifestVersion !== 2 && manifestVersion !== 3) {
    throw new Error(
      `Invalid extkit config "manifestVersion": ${JSON.stringify(manifestVersion)}. Expected: 2 or 3.`,
    );
  }
  const bundler = userConfig.bundler ?? "bun";
  if (bundler !== "bun" && bundler !== "vite") {
    throw new Error(
      `Invalid extkit config "bundler": ${JSON.stringify(bundler)}. Expected: "bun" or "vite".`,
    );
  }
  const minifier = userConfig.minifier ?? "bun";
  if (minifier !== "bun" && minifier !== "oxc") {
    throw new Error(
      `Invalid extkit config "minifier": ${JSON.stringify(minifier)}. Expected: "bun" or "oxc".`,
    );
  }
  const sourcemap = userConfig.sourcemap ?? "none";
  if (sourcemap !== "none" && sourcemap !== "linked" && sourcemap !== "inline") {
    throw new Error(
      `Invalid extkit config "sourcemap": ${JSON.stringify(sourcemap)}. Expected: "none", "linked", or "inline".`,
    );
  }
  const defaultSrcDir =
    !existsSync(join(absRoot, "entrypoints")) && existsSync(join(absRoot, "src", "entrypoints"))
      ? "src"
      : ".";
  const srcDir = resolve(absRoot, userConfig.srcDir ?? defaultSrcDir);
  const entrypointsDir = resolve(
    absRoot,
    userConfig.entrypointsDir ?? join(srcDir, "entrypoints"),
  );
  const defaultPublicDir = existsSync(join(srcDir, "public"))
    ? join(srcDir, "public")
    : join(absRoot, "public");
  const publicDir = resolve(
    absRoot,
    userConfig.publicDir ?? userConfig.folders?.public ?? defaultPublicDir,
  );
  const fillOutDir = (text: string): string =>
    text
      .replaceAll("{{browser}}", browser)
      .replaceAll("{{manifestVersion}}", String(manifestVersion))
      .replaceAll("{{mode}}", mode);
  const renderedOutTemplate = userConfig.outDirTemplate
    ? // The folder name lives inside dist/ already; "dist/x" or ".extension/x" would otherwise nest twice.
      fillOutDir(userConfig.outDirTemplate.replace(/^\.?\/?(?:dist|\.extension)\//, ""))
    : join(`${browser}-mv${manifestVersion}`);
  const outDir = resolve(
    absRoot,
    userConfig.outDir !== undefined ? fillOutDir(userConfig.outDir) : join(DEFAULT_OUT_ROOT, renderedOutTemplate),
  );
  const userManifest =
    typeof effectiveConfig.manifest === "function"
      ? effectiveConfig.manifest({ browser, manifestVersion, mode, command: mode === "development" ? "serve" : "build", vendorVersion })
      : (effectiveConfig.manifest ?? {});
  const resolvedManifest = isPlasmoProject(absRoot)
    ? { ...readPlasmoPackageManifest(absRoot), ...userManifest }
    : userManifest;

  const resolvedAlias: Record<string, string> = {
    "@": srcDir,
    "~": srcDir,
    "@@": absRoot,
    "~~": absRoot,
  };
  const tsconfigPath = join(absRoot, "tsconfig.json");
  if (existsSync(tsconfigPath)) {
    try {
      const tsJson = Bun.JSONC.parse(await Bun.file(tsconfigPath).text()) as {
        compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
      };
      const baseDir = tsJson.compilerOptions?.baseUrl
        ? resolve(absRoot, tsJson.compilerOptions.baseUrl)
        : absRoot;
      for (const [pat, targets] of Object.entries(tsJson.compilerOptions?.paths ?? {})) {
        const first = targets?.[0];
        if (!first) continue;
        const cleanKey = pat === "*" ? "" : pat.endsWith("/*") ? pat.slice(0, -2) : pat;
        const cleanTarget = first === "*" ? "." : first.endsWith("/*") ? first.slice(0, -2) : first;
        if (cleanKey && cleanTarget) {
          resolvedAlias[cleanKey] = resolve(baseDir, cleanTarget);
        }
      }
    } catch { /* ignore */ }
  }
  for (const [key, target] of Object.entries(effectiveConfig.alias ?? {})) {
    resolvedAlias[key] = resolve(absRoot, target);
  }
  const resolvedLocalesDir = userConfig.i18n?.localesDir
    ? resolve(absRoot, userConfig.i18n.localesDir)
    : undefined;
  const pruneUnusedLocales = userConfig.i18n?.pruneUnused ?? false;

  const resolvedTargets =
    effectiveConfig.targets && effectiveConfig.targets.length > 0
      ? effectiveConfig.targets
      : isPlasmoProject(absRoot)
        ? readPlasmoTargets(absRoot)
        : undefined;

  const resolved: ResolvedExtkitConfig = {
    mode,
    rootDir: absRoot,
    srcDir,
    publicDir,
    entrypointsDir,
    ...(overrides.filterEntrypoints ?? userConfig.filterEntrypoints
      ? { filterEntrypoints: overrides.filterEntrypoints ?? userConfig.filterEntrypoints }
      : {}),
    outDir,
    browser,
    ...(resolvedTargets && resolvedTargets.length > 0 ? { targets: resolvedTargets } : {}),
    ...(vendorVersion ? { vendorVersion } : {}),
    manifestVersion,
    copyIgnore: overrides.copyIgnore ?? effectiveConfig.copyIgnore ?? [],
    compileIgnore: overrides.compileIgnore ?? effectiveConfig.compileIgnore ?? [],
    bundler: effectiveConfig.bundler ?? "bun",
    reactCompiler: effectiveConfig.reactCompiler ?? false,
    crossOriginIsolated: effectiveConfig.crossOriginIsolated ?? false,
    minify: effectiveConfig.minify ?? mode === "production",
    minifier,
    dropConsole: overrides.dropConsole ?? effectiveConfig.dropConsole ?? false,
    sourcemap: effectiveConfig.sourcemap ?? "none",
    external: userConfig.external ?? [],
    plugins: userConfig.plugins ?? [],
    hooks: {},
    alias: resolvedAlias,
    ...(resolvedLocalesDir || pruneUnusedLocales
      ? { i18n: { ...(resolvedLocalesDir ? { localesDir: resolvedLocalesDir } : {}), ...(pruneUnusedLocales ? { pruneUnused: true } : {}) } }
      : {}),
    ...(userConfig.background ? { background: userConfig.background } : {}),
    ...(userConfig.keepPreviousBuild ? { keepPreviousBuild: true } : {}),
    ...(userConfig.performance ? { performance: userConfig.performance } : {}),
    ...(userConfig.checks ? { checks: userConfig.checks } : {}),
    ...(userConfig.webExt ? { webExt: userConfig.webExt } : {}),
    ...(userConfig.dev ? { dev: userConfig.dev } : {}),
    ...(userConfig.imports ? { imports: userConfig.imports } : {}),
    ...(userConfig.suppressWarnings ? { suppressWarnings: userConfig.suppressWarnings } : {}),
    ...(userConfig.unlistedMatches?.length ? { unlistedMatches: userConfig.unlistedMatches } : {}),
    ...(userConfig.define ? { define: userConfig.define } : {}),
    ...(userConfig.polyfill !== undefined ? { polyfill: userConfig.polyfill } : {}),
    ...(userConfig.folders ? { folders: userConfig.folders } : {}),
    ...(userConfig.hashContentScripts ? { hashContentScripts: userConfig.hashContentScripts } : {}),
    ...(userConfig.logLevel ? { logLevel: userConfig.logLevel } : {}),
    ...(userConfig.logFormat ? { logFormat: userConfig.logFormat } : {}),
    ...(userConfig.safari ? { safari: userConfig.safari } : {}),
    ...(userConfig.companionExtensions ? { companionExtensions: userConfig.companionExtensions } : {}),
    ...(userConfig.logger ? { logger: userConfig.logger } : {}),
    ...(overrides.debug ?? userConfig.debug ? { debug: true } : {}),
    manifest: resolvedManifest,
  };

  await runModules(resolved, userConfig.modules ?? [], userConfig.hooks ?? {});
  const logger = createExtkitLogger(resolved);
  await resolved.hooks["config:resolved"]?.({ config: resolved, logger });
  return resolved;
}

const LOG_LEVEL_RANK: Record<string, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

export function createExtkitLogger(config: Pick<
  ResolvedExtkitConfig,
  "suppressWarnings" | "debug" | "logLevel" | "logFormat" | "logger"
>) {
  const suppressWarnings = config.suppressWarnings ?? false;
  const debugEnabled = Boolean(config.debug || process.env.DEBUG || process.env.EXTKIT_DEBUG);
  const level = config.logLevel ?? (debugEnabled ? "debug" : "info");
  const rank = LOG_LEVEL_RANK[level] ?? 3;
  const fmt = config.logFormat ?? "pretty";

  const emit = (lvl: "error" | "warn" | "info" | "debug", args: unknown[]) => {
    if (rank < LOG_LEVEL_RANK[lvl]!) return;
    if (lvl === "warn" && suppressWarnings) return;
    if (fmt === "json" || fmt === "ndjson") {
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        level: lvl,
        message: args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "),
      });
      if (lvl === "error") console.error(line);
      else console.log(line);
      return;
    }
    if (lvl === "error") console.error("[extkit]", ...args);
    else if (lvl === "warn") console.warn("[extkit]", ...args);
    else if (lvl === "debug") console.debug("[extkit]", ...args);
    else console.log("[extkit]", ...args);
  };

  return {
    info: config.logger?.info ?? ((...args: unknown[]) => emit("info", args)),
    warn: config.logger?.warn ?? ((...args: unknown[]) => emit("warn", args)),
    error: config.logger?.error ?? ((...args: unknown[]) => emit("error", args)),
    debug: config.logger?.debug ?? ((...args: unknown[]) => emit("debug", args)),
  };
}
