import { existsSync, readFileSync, statSync } from "node:fs";
import { scanSorted } from "../util/sorted-fs";
import { ensureExtkitDependency, ensureSolidToolchain } from "./migrate-package";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateCjsBundle } from "../util/eval-bundle";
import { packedLocalesPlugin } from "../frameworks";
import { prepareProject } from "../project/prepare";
import type { ExtkitConfig, ExtkitPlugin } from "../types";
import { mapWxtModules, renderModules, type WxtModuleMapping } from "../compat/wxt-modules";
import { extractManifestSource, extractVitePlugins, vitePluginHint } from "./wxt-config-source";
import { DEFAULT_OUT_ROOT } from "../build/out-dir";

const WXT_CONFIG_FILES = [
  "wxt.config.ts",
  "wxt.config.mts",
  "wxt.config.js",
  "wxt.config.mjs",
] as const;

/**
 * `Bun.Glob` does not expand a globstar inside a brace alternative, so each
 * locale layout is scanned with its own pattern.
 */
const LOCALIZED_FILE_GLOBS = ["**/locales/*.json", "**/_locales/*/messages.json"] as const;

export interface WxtMigrationAction {
  kind: "create" | "transform";
  from?: string;
  to: string;
  description: string;
}

export interface WxtMigrateResult {
  rootDir: string;
  dryRun: boolean;
  isWxt: boolean;
  actions: WxtMigrationAction[];
  warnings: string[];
  /** Things to do by hand after the migration; they are advice, not problems, so they are not warnings. */
  manualSteps: string[];
}

export function isWxtProjectDir(rootDir: string): boolean {
  return (
    WXT_CONFIG_FILES.some((f) => existsSync(join(rootDir, f))) ||
    existsSync(join(rootDir, "entrypoints")) ||
    existsSync(join(rootDir, "src", "entrypoints"))
  );
}

function detectWxtFallbackPlugins(rootDir: string, wxtConfigText: string): ExtkitPlugin[] {
  const plugins: ExtkitPlugin[] = [];
  let shouldPackLocales =
    /packedLocalesPlugin|pack[-_]?locales|compress[-_]?locales|locale[-_]?compress/i.test(
      wxtConfigText,
    );

  if (!shouldPackLocales) {
    const localizedFiles = LOCALIZED_FILE_GLOBS.flatMap((pattern) => [
      ...[...new Bun.Glob(pattern).scanSync({ cwd: rootDir, onlyFiles: true })].sort(),
    ]);
    for (const rel of localizedFiles) {
      const norm = rel.replaceAll("\\", "/");
      if (
        norm.includes("node_modules") ||
        norm.endsWith("/en.json") ||
        norm === "en.json" ||
        norm.includes("/_locales/en/")
      ) {
        continue;
      }
      try {
        if (statSync(join(rootDir, rel)).size >= 1024) {
          shouldPackLocales = true;
          break;
        }
      } catch { /* ignore */ }
    }
  }

  if (shouldPackLocales) {
    plugins.push(packedLocalesPlugin({ rootDir }));
  }

  if (wxtConfigText.includes("sharedUiI18nPlugin")) {
    const bgPath = resolve(rootDir, "src/utils/i18n/i18n-background.ts");
    const uiPath = resolve(rootDir, "src/utils/i18n/i18n-utils.ts");
    if (existsSync(bgPath) && existsSync(uiPath)) {
      const bgNoExt = bgPath.replace(/\.ts$/, "").replaceAll("\\", "/");
      plugins.push({
        name: "extkit-shared-ui-i18n",
        passes: ["html"],
        setup(builder) {
          builder.onResolve({ filter: /i18n-background(?:\.[jt]s)?$/ }, (args) => {
            const raw = args.path.startsWith("@/")
              ? join(rootDir, "src", args.path.slice(2))
              : args.importer
                ? resolve(dirname(args.importer), args.path)
                : "";
            const norm = raw.replace(/\.[jt]s$/, "").replaceAll("\\", "/");
            if (norm === bgNoExt) {
              return { path: uiPath };
            }
            return undefined;
          });
        },
      });
    }
  }

  return plugins;
}

/**
 * Best-effort reader for `wxt.config.{ts,mts,js,mjs}` when `extkit.config.*` is not yet present.
 * Extracts `manifest`, `srcDir`, `alias`, and locale/i18n plugins so unmigrated WXT projects keep parity.
 */
export async function readWxtConfigFallback(rootDir: string): Promise<ExtkitConfig | undefined> {
  return (await readWxtConfigAndModules(rootDir))?.config;
}

async function readWxtConfigAndModules(
  rootDir: string,
): Promise<{ config: ExtkitConfig; mapping: WxtModuleMapping } | undefined> {
  const noModules: WxtModuleMapping = { modules: [], warnings: [] };
  for (const file of WXT_CONFIG_FILES) {
    const fullPath = join(rootDir, file);
    if (!existsSync(fullPath)) continue;
    const prevCwd = process.cwd();
    const wxtConfigText = (() => {
      try {
        return readFileSync(fullPath, "utf8");
      } catch {
        return "";
      }
    })();
    const autoPlugins = detectWxtFallbackPlugins(rootDir, wxtConfigText);
    // The config is the project's own code and may print (a banner, a debug line). That output goes to stderr, so
    // `migrate --json` still prints one JSON document on stdout.
    const realLog = console.log;
    const realInfo = console.info;
    console.log = (...a: unknown[]) => console.error(...a);
    console.info = (...a: unknown[]) => console.error(...a);
    try {
      process.chdir(rootDir);
      const mod = await import(`${pathToFileURL(fullPath).href}?t=${Date.now()}`);
      let loaded: unknown = mod?.default ?? mod;
      // `defineConfig(async () => ({ ... }))`: WXT calls the function with the build environment, so it is called here too.
      if (typeof loaded === "function") {
        loaded = await (loaded as (env: Record<string, unknown>) => unknown)({ command: "build", mode: "production", browser: "chrome", manifestVersion: 3 });
      }
      const raw = loaded as Partial<ExtkitConfig> | undefined;
      if (!raw || typeof raw !== "object") {
        console.warn(`[extkit] Warning: ${file} did not give an object, so none of its settings were migrated.`);
        continue;
      }

      const out: ExtkitConfig = {};
      if (typeof raw.srcDir === "string") out.srcDir = raw.srcDir;
      if (typeof raw.publicDir === "string") out.publicDir = raw.publicDir;
      if (typeof raw.entrypointsDir === "string") {
        // WXT resolves entrypointsDir relative to srcDir (when set), whereas ExtKit resolves it relative to rootDir.
        const ep = raw.entrypointsDir;
        out.entrypointsDir =
          raw.srcDir && !ep.startsWith("/") && !ep.startsWith(`${raw.srcDir}/`) && ep !== raw.srcDir
            ? `${raw.srcDir.replace(/\/+$/, "")}/${ep.replace(/^\.?\//, "")}`
            : ep;
      }
      if (Array.isArray(raw.filterEntrypoints)) out.filterEntrypoints = raw.filterEntrypoints;
      if (typeof raw.outDirTemplate === "string") out.outDirTemplate = raw.outDirTemplate;
      if (raw.webExt && typeof raw.webExt === "object") out.webExt = raw.webExt;
      if (raw.dev && typeof raw.dev === "object") out.dev = raw.dev;
      if (raw.alias && typeof raw.alias === "object") out.alias = raw.alias;
      if (raw.manifest && (typeof raw.manifest === "object" || typeof raw.manifest === "function")) {
        out.manifest = raw.manifest;
      }
      if (autoPlugins.length > 0) out.plugins = autoPlugins;
      const rawManifest = raw.manifest;
      const defaultLocale =
        typeof rawManifest === "object" && rawManifest !== null
          ? (rawManifest as { default_locale?: unknown }).default_locale
          : undefined;
      const mapping = mapWxtModules(
        raw as Record<string, unknown>,
        typeof defaultLocale === "string" ? defaultLocale : undefined,
      );
      mapping.warnings.push(...droppedWxtOptions(raw as Record<string, unknown>, file));
      if (mapping.modules.length > 0) out.modules = mapping.modules.map((m) => m.create());
      return { config: out, mapping };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[extkit] Warning: failed to evaluate ${file} (${msg}); falling back to static extraction.`);
      try {
        const srcDirMatch = wxtConfigText.match(/\bsrcDir\s*:\s*["']([^"']+)["']/);
        const entrypointsDirMatch = wxtConfigText.match(/\bentrypointsDir\s*:\s*["']([^"']+)["']/);
        const publicDirMatch = wxtConfigText.match(/\bpublicDir\s*:\s*["']([^"']+)["']/);
        const out: ExtkitConfig = {};
        if (srcDirMatch?.[1]) out.srcDir = srcDirMatch[1];
        if (publicDirMatch?.[1]) out.publicDir = publicDirMatch[1];
        if (entrypointsDirMatch?.[1]) {
          const ep = entrypointsDirMatch[1];
          out.entrypointsDir =
            out.srcDir && !ep.startsWith("/") && !ep.startsWith(`${out.srcDir}/`) && ep !== out.srcDir
              ? `${out.srcDir.replace(/\/+$/, "")}/${ep.replace(/^\.?\//, "")}`
              : ep;
        }
        if (autoPlugins.length > 0) out.plugins = autoPlugins;
        return Object.keys(out).length > 0 ? { config: out, mapping: noModules } : undefined;
      } catch {
        return undefined;
      }
    } finally {
      console.log = realLog;
      console.info = realInfo;
      try {
        process.chdir(prevCwd);
      } catch { /* ignore */ }
    }
  }
  return undefined;
}

/**
 * Migrates a WXT project (`wxt.config.ts`, `wxt/browser`, `wxt/storage`) to `extkit.config.ts`.
 */
/** Plugins the migration already replaces with a built-in one, so they are not reported as lost. */
const HANDLED_VITE_PLUGINS = /^(?:tailwind\w*|svelte|vue|react|solid\w*|unocss\w*)$/i;

/** Helpers that only wrap a plugin for typing (`asWxtPlugin(plugin)`), so the plugin inside is the one that counts. */
const PLUGIN_WRAPPER = /^(?:as\w*Plugin|fromVitePlugin|definePlugin)$/;

/**
 * Names of the plugins listed in `plugins: [ ... ]`, read from the config text without running it.
 * `plugins: [a(), asWxtPlugin(b(x)), c]` gives `a`, `b`, `c`. Only the first `plugins:` array is read.
 */
export function viteHookPluginNames(text: string): string[] {
  const start = /\bplugins\s*:\s*\[/.exec(text);
  if (!start) return [];
  const names: string[] = [];
  let depth = 0;
  let wrapperOpen = -1;
  const re = /([A-Za-z_$][\w$]*)|([([{])|([)\]}])|(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g;
  re.lastIndex = start.index + start[0].length;
  let unwrapNext = false;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[4]) continue;
    if (m[2]) {
      depth++;
      continue;
    }
    if (m[3]) {
      if (depth === 0) break;
      depth--;
      if (wrapperOpen >= 0 && depth <= wrapperOpen) wrapperOpen = -1;
      continue;
    }
    const name = m[1]!;
    const atTop = depth === 0;
    const insideWrapper = wrapperOpen >= 0 && depth === wrapperOpen + 1 && unwrapNext;
    if (atTop && PLUGIN_WRAPPER.test(name)) {
      wrapperOpen = depth;
      unwrapNext = true;
      continue;
    }
    if (atTop || insideWrapper) {
      if (!names.includes(name)) names.push(name);
      unwrapNext = false;
    }
  }
  return names;
}

export async function migrateWxtProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; keepOutputDir?: boolean; wrapVitePlugins?: boolean } = {},
): Promise<WxtMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const isWxt = isWxtProjectDir(absRoot);
  const actions: WxtMigrationAction[] = [];
  const warnings: string[] = [];
  const manualSteps: string[] = [];

  if (!isWxt) {
    warnings.push("No wxt.config.* or entrypoints/ directory found.");
  }

  const prevNodeEnv = process.env["NODE_ENV"];
  if (prevNodeEnv === undefined) process.env["NODE_ENV"] = "production";
  try {
  const wxtRead = await readWxtConfigAndModules(absRoot);
  const wxtCfg = wxtRead?.config ?? {};
  const wxtMapping = wxtRead?.mapping ?? { modules: [], warnings: [] };

  const configOut = join(absRoot, "extkit.config.ts");
  if (!existsSync(configOut)) {
    const serialized: Record<string, unknown> = {};
    if (wxtCfg.srcDir) serialized.srcDir = wxtCfg.srcDir;
    if (wxtCfg.entrypointsDir) serialized.entrypointsDir = wxtCfg.entrypointsDir;
    if (wxtCfg.publicDir) serialized.publicDir = wxtCfg.publicDir;
    if (wxtCfg.alias) serialized.alias = wxtCfg.alias;
    let dynamicManifestCode: string | undefined;
    let manifestPreamble: string[] = [];
    // A manifest that is a function, or reads process.env or a constant, is copied as written. Running it here and
    // writing down what it returned would fix `version`, drop the dev-only entries and lose the per-browser switches.
    const wxtConfigName = WXT_CONFIG_FILES.find((f) => existsSync(join(absRoot, f)));
    const manifestSource = wxtConfigName
      ? extractManifestSource(await readFile(join(absRoot, wxtConfigName), "utf8").catch(() => ""), wxtConfigName)
      : undefined;
    if (manifestSource) {
      dynamicManifestCode = manifestSource.expression;
      manifestPreamble = manifestSource.preamble;
      if (manifestSource.skipped.length > 0) {
        warnings.push(
          `${wxtConfigName} runs code at the top level that the manifest does not use, so it was not copied: ${manifestSource.skipped.map((s) => `line ${s.line}: ${s.code}`).join("; ")}. Add it to extkit.config.ts if the build needs it.`,
        );
      }
      if (manifestSource.droppedWxtNames.length > 0) {
        warnings.push(
          `The manifest in ${wxtConfigName} uses ${manifestSource.droppedWxtNames.join(", ")} from wxt. It was copied as written; replace those types with ManifestEnv from "extkitjs" (or remove them).`,
        );
      }
    } else if (typeof wxtCfg.manifest === "object" && wxtCfg.manifest) {
      serialized.manifest = wxtCfg.manifest;
    } else if (typeof wxtCfg.manifest === "function") {
      try {
        const chromeManifest = wxtCfg.manifest({ browser: "chrome", manifestVersion: 3, mode: "production" });
        const chromeMv2Manifest = wxtCfg.manifest({ browser: "chrome", manifestVersion: 2, mode: "production" });
        const firefoxManifest = wxtCfg.manifest({ browser: "firefox", manifestVersion: 3, mode: "production" });
        const safariManifest = wxtCfg.manifest({ browser: "safari", manifestVersion: 3, mode: "production" });
        const chromeJson = JSON.stringify(chromeManifest);
        const chromeMv2Json = JSON.stringify(chromeMv2Manifest);
        const firefoxJson = JSON.stringify(firefoxManifest);
        const safariJson = JSON.stringify(safariManifest);
        if (
          chromeJson === firefoxJson &&
          chromeJson === safariJson &&
          chromeJson === chromeMv2Json
        ) {
          serialized.manifest = chromeManifest;
        } else {
          const mv2Branch =
            chromeMv2Json !== chromeJson
              ? `env.manifestVersion === 2 ? ${JSON.stringify(chromeMv2Manifest, null, 2)} : `
              : "";
          const safariBranch =
            safariJson !== chromeJson
              ? `: env.browser === "safari"\n        ? ${JSON.stringify(safariManifest, null, 2)}\n        `
              : "";
          dynamicManifestCode = `(env: { browser: string; manifestVersion?: number }) =>\n    ${mv2Branch}(env.browser === "firefox" || env.browser === "firefox-android"\n      ? ${JSON.stringify(firefoxManifest, null, 2)}\n      ${safariBranch}: ${JSON.stringify(chromeManifest, null, 2)})`;
        }
      } catch {
        warnings.push("Dynamic wxt.config.ts manifest() threw during static evaluation; review extkit.config.ts.");
      }
      {
        warnings.push("The manifest() in wxt.config could not be copied as written, so extkit.config.ts holds what it returned when you migrated: check version, dev-only permissions and per-browser differences.");
      }
    }
    let shouldPackLocales = false;
    let viteHookPlugins: string[] = [];
    let viteHookConfigName = "";
    for (const cfgName of ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"]) {
      const p = join(absRoot, cfgName);
      if (existsSync(p)) {
        const txt = await readFile(p, "utf8").catch(() => "");
        if (/packedLocalesPlugin|pack[-_]?locales|compress[-_]?locales|locale[-_]?compress/i.test(txt)) {
          shouldPackLocales = true;
        }
        if (/\bvite\s*:\s*\(/.test(txt)) {
          const hints: string[] = [];
          if (/tailwind/i.test(txt)) hints.push("tailwindcss -> tailwindPlugin() (auto-detected)");
          if (/svelte/i.test(txt)) hints.push("svelte -> sveltePlugin() (auto-detected)");
          if (/modulePreload/i.test(txt)) hints.push("modulePreload -> not needed in Bun.build()");
          if (/fromVitePlugin|plugins\s*:/i.test(txt) && hints.length === 0) {
            hints.push("custom Vite plugins -> wrap with fromVitePlugin() or set bundler: 'vite'");
          }
          warnings.push(
            `${cfgName} defines custom \`vite()\` hook (not auto-copied): ${hints.join("; ") || "review plugins and wrap with fromVitePlugin() if needed"}.`,
          );
          viteHookPlugins = viteHookPluginNames(txt).filter((name) => !HANDLED_VITE_PLUGINS.test(name));
          viteHookConfigName = cfgName;
        }
        break;
      }
    }
    if (!shouldPackLocales) {
      const localizedFiles: string[] = [];
      for (const pattern of LOCALIZED_FILE_GLOBS) {
        for (const rel of await scanSorted(new Bun.Glob(pattern), { cwd: absRoot, onlyFiles: true })) {
          localizedFiles.push(rel);
        }
      }
      for (const rel of localizedFiles) {
        const norm = rel.replaceAll("\\", "/");
        if (
          norm.includes("node_modules") ||
          norm.endsWith("/en.json") ||
          norm === "en.json" ||
          norm.includes("/_locales/en/")
        ) {
          continue;
        }
        if (Bun.file(join(absRoot, rel)).size >= 1024) {
          shouldPackLocales = true;
          break;
        }
      }
    }
    let rootPkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
    const pkgFile = join(absRoot, "package.json");
    if (existsSync(pkgFile)) {
      try {
        rootPkg = JSON.parse(await readFile(pkgFile, "utf8")) as typeof rootPkg;
      } catch { /* ignore */ }
    }
    const localPkgName = (["extkitjs", "extkit", "extkitjs"] as const).find(
      (name) =>
        existsSync(join(absRoot, "node_modules", name)) ||
        Boolean(rootPkg.dependencies?.[name] || rootPkg.devDependencies?.[name]),
    );
    const hasLocalFramework = Boolean(localPkgName);
    // The packed-locales plugin is only written into the new config when extkit is installed in the project.
    const lostPlugins = viteHookPlugins.filter(
      (name) => !(name === "packedLocalesPlugin" && shouldPackLocales && hasLocalFramework),
    );
    // With --wrap-vite-plugins the plugins are added to the new config inside fromVitePlugin(); otherwise each is described
    // with the line to add by hand.
    const viteSource = viteHookConfigName
      ? extractVitePlugins(await readFile(join(absRoot, viteHookConfigName), "utf8").catch(() => ""), viteHookConfigName)
      : undefined;
    const wrappable = options.wrapVitePlugins && hasLocalFramework
      ? (viteSource?.plugins ?? []).filter((p) => lostPlugins.includes(p.name))
      : [];
    const wrapped = new Set(wrappable.map((p) => p.name));
    if (lostPlugins.length > 0) {
      const lines = lostPlugins.map((name) => {
        const src = viteSource?.plugins.find((p) => p.name === name);
        const where = src?.from ? ` (from ${src.from})` : "";
        if (wrapped.has(name)) return `  - ${name}${where}: added to extkit.config.ts as fromVitePlugin(${src!.code}). Check that the build output is the same.`;
        return `  - ${name}${where}: ${vitePluginHint(name)}. To keep it, add plugins: [fromVitePlugin(${src?.code ?? `${name}()`})] to extkit.config.ts (import fromVitePlugin from "extkitjs"), or run migrate again with --wrap-vite-plugins.`;
      });
      warnings.push(`Vite plugins in ${viteHookConfigName} that are not carried over: ${lostPlugins.join(", ")}.\n${lines.join("\n")}\nWithout them the extkit output can differ and be larger. Setting bundler: "vite" runs them all.`);
    }
    const mappedModules = wxtMapping.modules;
    warnings.push(...wxtMapping.warnings);
    if (!hasLocalFramework && wxtMapping.modules.length > 0) {
      warnings.push("Install extkitjs, then add the modules from the Modules guide (auto-icons, i18n) to extkit.config.ts.");
    }
    if (!hasLocalFramework && shouldPackLocales) {
      warnings.push(
        "Large locale files found. Install extkitjs and run the migration again, so extkit.config.ts adds packedLocalesPlugin(). Without it the locale JSON is bundled unpacked, about 850 KB larger on a project like 1Click.",
      );
    }
    const rendered = renderModules(mappedModules);
    const header = hasLocalFramework
      ? `import { defineConfig${shouldPackLocales ? ", packedLocalesPlugin" : ""}${wrappable.length > 0 ? ", fromVitePlugin" : ""} } from "${localPkgName}";\n${rendered.imports ? rendered.imports + "\n" : ""}\n`
      : `const defineConfig = <T,>(c: T): T => c;\n\n`;
    const pluginExprs = [
      ...(shouldPackLocales && hasLocalFramework ? ["packedLocalesPlugin()"] : []),
      ...wrappable.map((p) => `fromVitePlugin(${p.code})`),
    ];
    // Without extkitjs installed the config has no imports, so nothing it would need an import for can be written into it.
    const extraPluginEntry = !hasLocalFramework ? "" :
      (pluginExprs.length > 0 ? `plugins: [${pluginExprs.join(", ")}],\n  ` : "") +
      (mappedModules.length > 0 ? `modules: ${rendered.expression},\n  ` : "");
    const body = dynamicManifestCode
      ? `{\n  ${extraPluginEntry}${Object.entries(serialized).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v, null, 2)},`).join("\n  ")}${Object.keys(serialized).length ? "\n  " : ""}manifest: ${dynamicManifestCode},\n}`
      : (shouldPackLocales || mappedModules.length > 0 || wrappable.length > 0) && hasLocalFramework
        ? `{\n  ${extraPluginEntry}${Object.entries(serialized).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v, null, 2)}`).join(",\n  ")}\n}`
        : JSON.stringify(serialized, null, 2);
    const preamble = [...new Set([...manifestPreamble, ...(wrappable.length > 0 ? (viteSource?.preamble ?? []) : [])])];
    const configCode = `${header}${preamble.length > 0 ? `${preamble.join("\n")}\n\n` : ""}export default defineConfig(${body});\n`;
    actions.push({
      kind: "create",
      to: configOut,
      description: "Generate extkit.config.ts from wxt.config.*",
    });
    if (!dryRun) {
      await mkdir(absRoot, { recursive: true });
      await writeFile(configOut, configCode, "utf8");
    }
  }
  } finally {
    if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
  }

  const scanRoot = existsSync(join(absRoot, "src", "entrypoints"))
    ? join(absRoot, "src")
    : absRoot;
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,svelte,vue,d.ts}");
  // `from "wxt/x"`, `import("wxt/x")`, `require("wxt/x")` and the test mocks of it: mock.module (bun:test), vi.mock and
  // vi.importActual (vitest), jest.mock and jest.requireActual. A mock left on "wxt/browser" would stop replacing the
  // module the source now imports.
  const wxtImportTargetRe =
    /(from\s+|import\s*\(\s*|\brequire\s*\(\s*|\b(?:mock|doMock|unmock|importActual|importMock|requireActual|requireMock)(?:\.module)?\s*\(\s*)(["'])wxt\/(?:browser|storage|sandbox|client|utils\/(?:storage|define-background|define-content-script|define-unlisted-script|inject-script|content-script-context|shadow-root-ui|integrated-ui|iframe-ui|match-patterns|define-wxt-plugin|define-app-config|app-config|content-script-ui\/[\w-]+))\2/g;
  // Sources, plus test folders next to src/ (tests that mock wxt/* live there as often as beside the code).
  const scanFiles: Array<{ full: string; rel: string }> = [];
  for (const rel of await scanSorted(glob, { cwd: scanRoot, onlyFiles: true })) scanFiles.push({ full: join(scanRoot, rel), rel });
  if (scanRoot !== absRoot) {
    for (const dir of ["test", "tests", "__tests__", "e2e"]) {
      if (!existsSync(join(absRoot, dir))) continue;
      for (const rel of await scanSorted(glob, { cwd: join(absRoot, dir), onlyFiles: true })) scanFiles.push({ full: join(absRoot, dir, rel), rel: `${dir}/${rel}` });
    }
  }
  for (const { full, rel } of scanFiles) {
    if (rel.includes("node_modules") || rel.startsWith(".") || /(?:^|\/)(?:wxt|vite|vitest|tailwind|postcss|eslint)\.config\.[cm]?[jt]s$/.test(rel)) continue;
    const raw = await readFile(full, "utf8");
    const rewritten = raw
      .replace(wxtImportTargetRe, '$1"extkitjs/client"')
      // The test helpers (`fakeBrowser`) live in extkitjs/testing.
      .replace(/(from\s+|import\s*\(\s*|\brequire\s*\(\s*)(["'])wxt\/testing(?:\/[\w-]+)?\2/g, '$1"extkitjs/testing"');
    if (rewritten !== raw) {
      actions.push({
        kind: "transform",
        from: full,
        to: full,
        description: `Rewrite wxt/* imports -> extkitjs/client in ${rel}`,
      });
      if (!dryRun) await writeFile(full, rewritten, "utf8");
    }
  }

  const rootTsconfigPath = join(absRoot, "tsconfig.json");
  if (existsSync(rootTsconfigPath)) {
    try {
      const tsRaw = await readFile(rootTsconfigPath, "utf8");
      const tsJson = Bun.JSONC.parse(tsRaw) as { include?: string[] };
      if (
        Array.isArray(tsJson.include) &&
        !tsJson.include.some((inc) => inc.includes(".extkit/types"))
      ) {
        tsJson.include.push(".extkit/types/**/*.d.ts");
        actions.push({
          kind: "transform",
          from: rootTsconfigPath,
          to: rootTsconfigPath,
          description: "Add .extkit/types/**/*.d.ts to tsconfig.json include",
        });
        if (!dryRun) {
          const includeRe = /("include"\s*:\s*\[)([\s\S]*?)(\])/;
          if (includeRe.test(tsRaw)) {
            const patched = tsRaw.replace(includeRe, (_m, open, inner, close) => {
              const trimmed = inner.trimEnd();
              const needsComma = trimmed.length > 0 && !trimmed.endsWith(",");
              return `${open}${trimmed}${needsComma ? "," : ""}\n    ".extkit/types/**/*.d.ts"\n  ${close}`;
            });
            await writeFile(rootTsconfigPath, patched, "utf8");
          } else {
            await writeFile(rootTsconfigPath, JSON.stringify(tsJson, null, 2) + "\n", "utf8");
          }
        }
      }
    } catch { /* ignore */ }
  }

  // WXT's generated tsconfig lives in .wxt/; extkit's is .extkit/tsconfig.json (written by `extkit prepare` and by a build).
  if (existsSync(rootTsconfigPath)) {
    try {
      const tsRaw = await readFile(rootTsconfigPath, "utf8");
      const wxtTsconfigRe = /"(?:\.\/)?\.wxt\/tsconfig\.json"/g;
      if (wxtTsconfigRe.test(tsRaw)) {
        actions.push({
          kind: "transform",
          from: rootTsconfigPath,
          to: rootTsconfigPath,
          description: 'Point tsconfig.json "extends" at ./.extkit/tsconfig.json (extkit prepare generates it)',
        });
        if (!dryRun) await writeFile(rootTsconfigPath, tsRaw.replace(/"(?:\.\/)?\.wxt\/tsconfig\.json"/g, '"./.extkit/tsconfig.json"'), "utf8");
      }
    } catch { /* ignore */ }
  }

  const pkgPath = join(absRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkgRaw = await readFile(pkgPath, "utf8");
      const pkgJson = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
      if (pkgJson.scripts && typeof pkgJson.scripts === "object") {
        let changed = false;
        for (const [k, v] of Object.entries(pkgJson.scripts)) {
          if (typeof v !== "string") continue;
          // A bare `wxt` (or `wxt -b firefox`) starts the dev server; `extkit` with no command only prints help.
          const next = v
            .split(/(&&|;|\|\|)/)
            .map((part) => part.replace(/^(\s*(?:(?:bunx|npx)\s+)?)wxt(?=\s*$|\s+-)/, "$1extkit dev"))
            .join("")
            .replace(/\bwxt\s+zip\b/g, "extkit pack")
            .replace(/\bwxt\b/g, "extkit")
            .replace(/(?<![\w-])extkit\b[^&;|]*/g, translateWxtFlags)
            .replace(options.keepOutputDir ? /(?!)/g : /\.output\//g, `${DEFAULT_OUT_ROOT}/`);
          if (next !== v) {
            pkgJson.scripts[k] = next;
            changed = true;
          }
        }
        if (changed) {
          actions.push({
            kind: "transform",
            from: pkgPath,
            to: pkgPath,
            description: "Update package.json scripts from wxt/.output to extkit/dist",
          });
          if (!dryRun) {
            await writeFile(pkgPath, JSON.stringify(pkgJson, null, 2) + "\n", "utf8");
          }
        }
      }
    } catch { /* ignore */ }
  }

  if (!dryRun) {
    const srcRoot = existsSync(join(absRoot, "src", "entrypoints")) ? join(absRoot, "src") : absRoot;
    const epRoot = join(srcRoot, "entrypoints");
    if (existsSync(epRoot)) {
      const csGlob = new Bun.Glob("**/*.content.{ts,tsx,js,jsx,mts,mjs}");
      const csIdxGlob = new Bun.Glob("**/*.content/index.{ts,tsx,js,jsx,mts,mjs}");
      const csFiles: string[] = [];
      for (const rel of await scanSorted(csGlob, { cwd: epRoot, onlyFiles: true })) csFiles.push(join(epRoot, rel));
      for (const rel of await scanSorted(csIdxGlob, { cwd: epRoot, onlyFiles: true })) csFiles.push(join(epRoot, rel));

      const loadedEnv: Record<string, string> = {};
      for (const envDir of [resolve(absRoot, "../.."), resolve(absRoot, ".."), absRoot]) {
        for (const envName of [".env.example", ".env"]) {
          const envFile = join(envDir, envName);
          if (!existsSync(envFile)) continue;
          try {
            for (const line of (await readFile(envFile, "utf8")).split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith("#")) continue;
              const eq = trimmed.indexOf("=");
              if (eq <= 0) continue;
              const k = trimmed.slice(0, eq).trim();
              let v = trimmed.slice(eq + 1).trim();
              if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
                v = v.slice(1, -1);
              }
              loadedEnv[k] = v;
            }
          } catch { /* ignore */ }
        }
      }

      for (const csFile of csFiles) {
        const text = await readFile(csFile, "utf8");
        const matchKey = /\bmatches\s*:/.exec(text);
        if (!matchKey) continue;
        const valStart = matchKey.index + matchKey[0].length;
        const rest = text.slice(valStart);
        const wsLead = rest.match(/^\s*/)?.[0].length ?? 0;
        const exprStart = valStart + wsLead;
        // Extract balanced expression up to top-level `,` or `}`
        let depthParen = 0;
        let depthBrack = 0;
        let depthBrace = 0;
        let inStr: string | null = null;
        let exprEnd = exprStart;
        for (let i = exprStart; i < text.length; i++) {
          const ch = text[i]!;
          if (inStr) {
            if (ch === "\\" && i + 1 < text.length) {
              i++;
              continue;
            }
            if (ch === inStr) inStr = null;
            continue;
          }
          if (ch === "'" || ch === '"' || ch === "`") {
            inStr = ch;
            continue;
          }
          if (ch === "(") depthParen++;
          else if (ch === ")") depthParen--;
          else if (ch === "[") depthBrack++;
          else if (ch === "]") depthBrack--;
          else if (ch === "{") depthBrace++;
          else if (ch === "}") {
            if (depthParen === 0 && depthBrack === 0 && depthBrace === 0) {
              exprEnd = i;
              break;
            }
            depthBrace--;
          } else if (ch === "," && depthParen === 0 && depthBrack === 0 && depthBrace === 0) {
            exprEnd = i;
            break;
          }
        }
        const rhs = text.slice(exprStart, exprEnd).trim();
        if (!rhs) continue;
        if (rhs.startsWith("[") && /^\[(?:\s*(?:"[^"]*"|'[^']*'|`[^`]*`)\s*,?)*\s*\]$/.test(rhs)) {
          continue;
        }

        try {
            const built = await Bun.build({
            entrypoints: [csFile],
            target: "bun",
            format: "cjs",
            define: {
              ...Object.fromEntries(
                Object.entries(loadedEnv).map(([k, v]) => [`import.meta.env.${k}`, JSON.stringify(v)]),
              ),
              "import.meta.env.DEV": "false",
              "import.meta.env.PROD": "true",
              "import.meta.env.BROWSER": '"chrome"',
              "import.meta.env.MANIFEST_VERSION": "3",
              "import.meta.env": JSON.stringify({ DEV: false, PROD: true, BROWSER: "chrome", MANIFEST_VERSION: 3, ...loadedEnv }),
              "import.meta": JSON.stringify({ env: { DEV: false, PROD: true, BROWSER: "chrome", MANIFEST_VERSION: 3, ...loadedEnv } }),
            },
            plugins: [
              {
                name: "wxt-cs-meta-eval",
                setup(b) {
                  b.onResolve({ filter: /^(#imports|wxt(\/.*)?|extkit(\/.*)?)$/ }, () => ({
                    path: "wxt-cs-stub",
                    namespace: "wxt-cs-stub",
                  }));
                  b.onLoad({ filter: /.*/, namespace: "wxt-cs-stub" }, () => ({
                    contents: `const noop = () => {};
const proxy = new Proxy(noop, {
  get: (_t, p) => (p === "then" ? undefined : proxy),
  apply: () => proxy,
});
export function defineContentScript(cfg) { return cfg; }
export function defineBackground(fn) { return fn; }
export function defineUnlistedScript(fn) { return fn; }
export const browser = proxy;
export const storage = proxy;
export const i18n = { t: (k) => k, getUILanguage: () => "en" };
`,
                    loader: "js",
                  }));
                  b.onResolve({ filter: /.*/ }, (a) => {
                    if (a.path === "#imports" || a.path === "wxt" || a.path.startsWith("wxt/") || a.path === "extkitjs" || a.path.startsWith("extkitjs/")) {
                      return undefined;
                    }
                    const tsPath = join(absRoot, "tsconfig.json");
                    if (existsSync(tsPath)) {
                      try {
                        const tsJson = Bun.JSONC.parse(readFileSync(tsPath, "utf8")) as {
                          compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
                        };
                        const baseDir = tsJson.compilerOptions?.baseUrl ? resolve(absRoot, tsJson.compilerOptions.baseUrl) : absRoot;
                        const sorted = Object.entries(tsJson.compilerOptions?.paths ?? {}).sort((x, y) => y[0].length - x[0].length);
                        for (const [pat, targets] of sorted) {
                          const first = targets?.[0];
                          if (!first) continue;
                          const k = pat === "*" ? "" : pat.endsWith("/*") ? pat.slice(0, -2) : pat;
                          const t = first === "*" ? "." : first.endsWith("/*") ? first.slice(0, -2) : first;
                          if (a.path === k || a.path.startsWith(`${k}/`)) {
                            const sub = a.path === k ? resolve(baseDir, t) : resolve(baseDir, t, a.path.slice(k.length + 1));
                            try {
                              return { path: Bun.resolveSync(sub, absRoot) };
                            } catch {
                              return { path: sub };
                            }
                          }
                        }
                      } catch { /* ignore */ }
                    }
                    if (a.path.startsWith("@/") || a.path.startsWith("~/")) {
                      const target = resolve(srcRoot, a.path.slice(2));
                      try {
                        return { path: Bun.resolveSync(target, srcRoot) };
                      } catch {
                        return { path: target };
                      }
                    }
                    return undefined;
                  });
                },
              },
            ],
          });
          if (built.success && built.outputs[0]) {
            const js = await built.outputs[0].text();
            const mod: { exports: unknown } = { exports: {} };
            const prevEnvEntries = new Map<string, string | undefined>();
            for (const [k, v] of Object.entries(loadedEnv)) {
              prevEnvEntries.set(k, process.env[k]);
              if (process.env[k] === undefined) process.env[k] = v;
            }
            // The content script is evaluated with permissive stand-ins for the globals WXT injects.
            const g = globalThis as Record<string, unknown>;
            const stubbed = ["defineContentScript", "browser", "chrome", "storage", "i18n"] as const;
            const previous = Object.fromEntries(stubbed.map((name) => [name, g[name]]));
            const noop = () => {};
            const gProxy: () => unknown = new Proxy(noop, {
              get: (_t, p) => (p === "then" ? undefined : gProxy),
              apply: () => gProxy,
            });
            g["defineContentScript"] = (c: unknown) => c;
            g["browser"] = gProxy;
            g["chrome"] = gProxy;
            g["storage"] = gProxy;
            g["i18n"] = { t: (k: string) => k, getUILanguage: () => "en" };
            try {
              mod.exports = evaluateCjsBundle(js, csFile, require);
            } finally {
              for (const [k, prev] of prevEnvEntries) {
                if (prev === undefined) delete process.env[k];
                else process.env[k] = prev;
              }
              for (const name of stubbed) g[name] = previous[name];
            }
            const exported = mod.exports as { default?: unknown } | undefined;
            const resolvedCfg = (exported?.default ?? exported) as { matches?: unknown | undefined } | undefined;
            if (Array.isArray(resolvedCfg?.matches) && resolvedCfg.matches.every((x: unknown) => typeof x === "string") && resolvedCfg.matches.length > 0) {
              const updated = text.slice(0, exprStart) + JSON.stringify(resolvedCfg.matches) + text.slice(exprEnd);
              await writeFile(csFile, updated, "utf8");
              actions.push({
                kind: "transform",
                from: csFile,
                to: csFile,
                description: `Inline evaluated content-script matches in ${csFile.slice(absRoot.length + 1)}`,
              });
            }
          }
        } catch { /* ignore */ }
      }
    }
    await prepareProject(absRoot).catch(() => {});
  }

  // Warn about any remaining `.output/` references in repo scripts or tests (with file:line)
  const leftoverOutputRefs: string[] = [];
  const scriptGlob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs,cjs,sh,json,yml,yaml}");
  for (const subDir of ["scripts", "test", "tests"]) {
    const fullSub = join(absRoot, subDir);
    if (!existsSync(fullSub)) continue;
    for (const rel of await scanSorted(scriptGlob, { cwd: fullSub, onlyFiles: true })) {
      try {
        const text = await readFile(join(fullSub, rel), "utf8");
        const lines = text.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (line.includes(".output/")) {
            leftoverOutputRefs.push(`${subDir}/${rel.replaceAll("\\", "/")}:${idx + 1}`);
          }
        });
      } catch { /* ignore */ }
    }
  }
  if (leftoverOutputRefs.length > 0 && !options.keepOutputDir) {
    warnings.push(
      `Remaining .output/ references found (update to dist/): ${leftoverOutputRefs.join(", ")}`,
    );
  }

  if (isWxt) {
    try {
      const finalPkg = JSON.parse(await readFile(join(absRoot, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const wxtPackages = Object.keys({ ...finalPkg.dependencies, ...finalPkg.devDependencies }).filter(
        (n) => n === "wxt" || n.startsWith("@wxt-dev/"),
      );
      if (wxtPackages.length > 0) {
        manualSteps.push(
          `package.json still lists ${wxtPackages.join(", ")}. They are kept because other code may still import from them; remove them once the build passes.`,
        );
      }
    } catch { /* no readable package.json */ }
    const dep = await ensureExtkitDependency(absRoot, dryRun);
    if (dep) actions.push(dep);
    const solid = await ensureSolidToolchain(absRoot, dryRun);
    if (solid) actions.push(solid);
  }

  return {
    rootDir: absRoot,
    dryRun,
    isWxt,
    actions,
    warnings,
    manualSteps,
  };
}

/**
 * WXT flags that extkit spells differently, rewritten inside one `extkit ...` command: `--mv2`/`--mv3` become `--mv 2`/`--mv 3`
 * and `-m` becomes `--mode`. The WXT `--sources` flag has no extkit flag (a Firefox pack adds the sources by itself), so it is dropped.
 */
export function translateWxtFlags(command: string): string {
  return command
    .replace(/(?<=\s)--mv([23])(?=\s|$)/g, "--mv $1")
    .replace(/(?<=\s)-m(?=\s)/g, "--mode")
    .replace(/(?<=\s)--sources(?=\s|$)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/, "");
}

/** wxt.config options that have a place in extkit.config.ts (or are handled elsewhere: `modules`, `vite`, `manifest`). */
const CARRIED_WXT_OPTIONS = new Set([
  "srcDir", "publicDir", "entrypointsDir", "filterEntrypoints", "outDirTemplate", "webExt", "dev", "alias", "manifest",
  "modules", "vite", "extensionApi",
]);

const WXT_OPTION_HINTS: Record<string, string> = {
  outDir: "extkit builds into dist/; use outDirTemplate to change the folder names",
  zip: "the archive name is set with --filename on extkit pack",
  runner: "the dev browser is set with webExt or the --chromium-binary / --gecko-binary flags",
  hooks: "move the logic into an extkit module or plugin",
  imports: "auto-imports are not generated; add explicit imports",
  manifestVersion: "pass --mv 2 or --mv 3",
  browser: "pass -b <browser>",
  suffix: "no equivalent",
  transformManifest: "use a manifest function in extkit.config.ts",
  analysis: "run extkit build --analyze",
};

/** One warning per wxt.config option that was not carried over, so a dropped setting is not found out later. */
export function droppedWxtOptions(raw: Record<string, unknown>, file: string): string[] {
  const out: string[] = [];
  for (const key of Object.keys(raw)) {
    if (CARRIED_WXT_OPTIONS.has(key) || raw[key] === undefined) continue;
    const hint = WXT_OPTION_HINTS[key];
    out.push(`${file}: the option "${key}" is not carried over to extkit.config.ts${hint ? ` (${hint})` : ""}. Check that nothing depends on it.`);
  }
  return out;
}
