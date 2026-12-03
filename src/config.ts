import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { isPlasmoProject, readPlasmoPackageManifest } from "./plasmo";
import { resolveRuntimeModule } from "./runtime-resolve";
import { readWxtConfigFallback } from "./wxt-migrate";
import type {
  BunextConfig,
  BrowserTarget,
  BuildMode,
  ManifestVersion,
  ResolvedBunextConfig,
} from "./types";

const CONFIG_FILES = [
  "bunext.config.ts",
  "bunext.config.js",
  "bunext.config.mjs",
  "bunext.config.jsonc",
  "bunext.config.json",
  "bunext.config.toml",
] as const;

export function defineConfig(config: BunextConfig): BunextConfig {
  return config;
}

export function defineBunextModule(mod: import("./types").BunextModule): import("./types").BunextModule {
  return mod;
}

export interface LoadConfigOverrides {
  browser?: BrowserTarget;
  vendorVersion?: string;
  manifestVersion?: ManifestVersion;
  mode?: BuildMode;
  dropConsole?: boolean;
  copyIgnore?: string[];
  compileIgnore?: string[];
}

export async function saveProjectDefaults(
  rootDir: string,
  defaults: Partial<Pick<BunextConfig, "browser" | "manifestVersion" | "vendorVersion" | "dropConsole" | "copyIgnore" | "compileIgnore">>,
): Promise<string> {
  const rcPath = join(resolve(rootDir), ".bunextrc.json");
  let existing: Record<string, unknown> = {};
  if (existsSync(rcPath)) {
    try {
      existing = Bun.JSONC.parse(await Bun.file(rcPath).text()) as Record<string, unknown>;
    } catch {}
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
): Promise<ResolvedBunextConfig> {
  const absRoot = resolve(rootDir);
  const mode: BuildMode = overrides.mode ?? "production";
  if (process.env["NODE_ENV"] === undefined) {
    process.env["NODE_ENV"] = mode;
  }
  let rcDefaults: Partial<BunextConfig> = {};
  const rcPath = join(absRoot, ".bunextrc.json");
  if (existsSync(rcPath)) {
    try {
      rcDefaults = Bun.JSONC.parse(await Bun.file(rcPath).text()) as Partial<BunextConfig>;
    } catch {}
  }
  let userConfig: BunextConfig = {};

  let foundConfig = false;
  for (const file of CONFIG_FILES) {
    const fullPath = join(absRoot, file);
    const bunFile = Bun.file(fullPath);
    if (!(await bunFile.exists())) continue;
    foundConfig = true;

    if (file.endsWith(".jsonc") || file.endsWith(".json")) {
      userConfig = Bun.JSONC.parse(await bunFile.text()) as BunextConfig;
    } else if (file.endsWith(".toml")) {
      userConfig = Bun.TOML.parse(await bunFile.text()) as BunextConfig;
    } else {
      const req = createRequire(import.meta.url);
      const rootPrefix = absRoot.replaceAll("\\", "/").toLowerCase() + "/";
      for (const cacheKey of Object.keys(req.cache)) {
        const norm = cacheKey.replaceAll("\\", "/").toLowerCase();
        if (norm.startsWith(rootPrefix) && !norm.includes("/node_modules/")) {
          try {
            delete req.cache[cacheKey];
          } catch {}
        }
      }
      try {
        delete req.cache[fullPath];
      } catch {}
      let mod: any;
      try {
        mod = req(fullPath);
      } catch (err) {
        if (/Cannot find (?:module|package) ['"]bunext/.test(String(err))) {
          const built = await Bun.build({
            entrypoints: [fullPath],
            target: "bun",
            format: "cjs",
            plugins: [
              {
                name: "bunext-config-self",
                setup(b) {
                  b.onResolve({ filter: /^bunext(\/.*)?$/ }, (a) => {
                    const sub = a.path === "bunext" ? "index" : a.path.slice("bunext/".length);
                    return { path: resolveRuntimeModule(sub === "test" ? "testing" : sub) };
                  });
                },
              },
            ],
          });
          if (!built.success || !built.outputs[0]) throw err;
          const js = await built.outputs[0].text();
          const m = { exports: {} as any };
          const body = js.replace(/^\/\/[^\n]*\n/, "").trim();
          if (body.startsWith("(function(exports, require, module")) {
            const cjsWrapper = new Function(`return ${body}`)() as (
              exports: any,
              require: NodeRequire,
              module: { exports: any },
              __filename: string,
              __dirname: string,
            ) => void;
            cjsWrapper(m.exports, req, m, fullPath, dirname(fullPath));
          } else {
            new Function("require", "module", "exports", js)(req, m, m.exports);
          }
          mod = m.exports;
        } else {
          throw err;
        }
      }
      userConfig = (mod?.default ?? mod) as BunextConfig;
    }
    break;
  }

  if (!foundConfig) {
    const wxtFallback = await readWxtConfigFallback(absRoot);
    if (wxtFallback) userConfig = wxtFallback;
  }

  const effectiveConfig: BunextConfig = { ...rcDefaults, ...userConfig };
  const browser = overrides.browser ?? effectiveConfig.browser ?? "chrome";
  if (!new Set(["chrome", "firefox", "firefox-android", "safari", "edge", "opera"]).has(browser)) {
    throw new Error(
      `Invalid bunext config "browser": ${JSON.stringify(browser)}. Expected: chrome, firefox, firefox-android, safari, edge, opera.`,
    );
  }
  const vendorVersion = overrides.vendorVersion ?? effectiveConfig.vendorVersion;
  const manifestVersion = overrides.manifestVersion ?? effectiveConfig.manifestVersion ?? 3;
  if (manifestVersion !== 2 && manifestVersion !== 3) {
    throw new Error(
      `Invalid bunext config "manifestVersion": ${JSON.stringify(manifestVersion)}. Expected: 2 or 3.`,
    );
  }
  const bundler = userConfig.bundler ?? "bun";
  if (bundler !== "bun" && bundler !== "vite") {
    throw new Error(
      `Invalid bunext config "bundler": ${JSON.stringify(bundler)}. Expected: "bun" or "vite".`,
    );
  }
  const sourcemap = userConfig.sourcemap ?? "none";
  if (sourcemap !== "none" && sourcemap !== "linked" && sourcemap !== "inline") {
    throw new Error(
      `Invalid bunext config "sourcemap": ${JSON.stringify(sourcemap)}. Expected: "none", "linked", or "inline".`,
    );
  }
  const defaultSrcDir =
    !existsSync(join(absRoot, "entrypoints")) && existsSync(join(absRoot, "src", "entrypoints"))
      ? "src"
      : ".";
  const srcDir = resolve(absRoot, userConfig.srcDir ?? defaultSrcDir);
  const outDir = resolve(
    absRoot,
    userConfig.outDir ?? join("dist", `${browser}-mv${manifestVersion}`),
  );
  const userManifest =
    typeof effectiveConfig.manifest === "function"
      ? effectiveConfig.manifest({ browser, manifestVersion, mode, vendorVersion })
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
    } catch {}
  }
  for (const [key, target] of Object.entries(effectiveConfig.alias ?? {})) {
    resolvedAlias[key] = resolve(absRoot, target);
  }
  const resolvedLocalesDir = userConfig.i18n?.localesDir
    ? resolve(absRoot, userConfig.i18n.localesDir)
    : undefined;
  const pruneUnusedLocales = userConfig.i18n?.pruneUnused ?? false;

  const resolved: ResolvedBunextConfig = {
    rootDir: absRoot,
    srcDir,
    entrypointsDir: join(srcDir, "entrypoints"),
    outDir,
    browser,
    ...(vendorVersion ? { vendorVersion } : {}),
    manifestVersion,
    copyIgnore: overrides.copyIgnore ?? effectiveConfig.copyIgnore ?? [],
    compileIgnore: overrides.compileIgnore ?? effectiveConfig.compileIgnore ?? [],
    bundler: effectiveConfig.bundler ?? "bun",
    reactCompiler: effectiveConfig.reactCompiler ?? false,
    crossOriginIsolated: effectiveConfig.crossOriginIsolated ?? false,
    minify: effectiveConfig.minify ?? mode === "production",
    dropConsole: overrides.dropConsole ?? effectiveConfig.dropConsole ?? false,
    sourcemap: effectiveConfig.sourcemap ?? "none",
    external: userConfig.external ?? [],
    plugins: userConfig.plugins ?? [],
    hooks: userConfig.hooks ?? {},
    alias: resolvedAlias,
    ...(resolvedLocalesDir || pruneUnusedLocales
      ? { i18n: { ...(resolvedLocalesDir ? { localesDir: resolvedLocalesDir } : {}), ...(pruneUnusedLocales ? { pruneUnused: true } : {}) } }
      : {}),
    ...(userConfig.performance ? { performance: userConfig.performance } : {}),
    manifest: resolvedManifest,
  };

  for (const mod of userConfig.modules ?? []) {
    await mod.setup(resolved);
  }
  return resolved;
}
