import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { discoverEntrypoints } from "../build/entrypoints";

export interface MigrationCheckReport {
  rootDir: string;
  extensionRoot?: string;
  isWxtProject: boolean;
  ready: boolean;
  needsManualReview: boolean;
  reviewChecklist: string[];
  entrypointsFound: string[];
  blockers: string[];
  warnings: string[];
}

const WXT_CONFIG_FILES = ["wxt.config.ts", "wxt.config.mts", "wxt.config.cts", "wxt.config.js", "wxt.config.mjs", "wxt.config.cjs"];
const EXTKIT_CONFIG_FILES = ["extkit.config.ts", "extkit.config.mts", "extkit.config.js", "extkit.config.mjs", "extkit.config.cjs", "extkit.config.json", "extkit.config.jsonc"];

/** wxt.config options with no automatic equivalent, checked by name because the config is code and is not run. */
const UNSUPPORTED_OPTIONS: Record<string, string> = {
  runner: "browser start-up settings, set browser options in extkit.config.ts",
  zip: "zip settings, use `extkit zip` options",
  analysis: "bundle analysis, use `extkit build --analyze`",
  hooks: "build hooks, rewrite them as extkit plugins",
  webExt: "web-ext start-up settings",
  modules: "WXT modules, check each has an extkit replacement",
};

/** Blanks out comments and string contents, keeping everything else (and line breaks) in place. */
function stripCommentsAndStrings(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1 ")
    .replace(/(["'`])(?:\\.|(?!\1)[\s\S])*?\1/g, (m) => m[0] + " ".repeat(Math.max(0, m.length - 2)) + m[0]);
}

const BUN_PLUGIN_REPLACEMENTS: Record<string, string> = {
  "@wxt-dev/module-solid": "solidPlugin() from extkitjs/frameworks",
  "@wxt-dev/unocss": "unocssPlugin() from extkitjs/frameworks",
};

async function findExtensionRoots(absRoot: string): Promise<string[]> {
  const direct = [join(absRoot, "src", "entrypoints"), join(absRoot, "entrypoints")];
  for (const d of direct) {
    if (existsSync(d)) return [absRoot];
  }

  // Monorepo fallback: apps/*/entrypoints, packages/*/entrypoints, extensions/*/entrypoints
  const found: string[] = [];
  const patterns = [
    "apps/*/entrypoints",
    "apps/*/src/entrypoints",
    "packages/*/entrypoints",
    "packages/*/src/entrypoints",
    "extensions/*/entrypoints",
    "extensions/*/src/entrypoints",
  ];
  for (const pattern of patterns) {
    const glob = new Bun.Glob(pattern);
    for await (const rel of glob.scan({ cwd: absRoot, onlyFiles: false })) {
      const full = join(absRoot, rel);
      const pkgRoot = rel.includes("/src/") || rel.includes("\\src\\")
        ? dirname(dirname(full))
        : dirname(full);
      if (!found.includes(pkgRoot)) found.push(pkgRoot);
    }
  }
  return found.length > 0 ? found : [absRoot];
}

/**
 * Inspects an existing WXT project (including monorepos) and reports concrete
 * migration blockers instead of an arbitrary percentage score.
 */
export async function checkWxtProject(rootDir = process.cwd()): Promise<MigrationCheckReport> {
  const absRoot = resolve(rootDir);
  const candidateRoots = await findExtensionRoots(absRoot);
  const first = await checkExtension(absRoot, candidateRoots[0] ?? absRoot);
  if (candidateRoots.length < 2) return first;
  // A monorepo: every extension folder is checked, and the findings of the others are labelled with their folder.
  const merged: MigrationCheckReport = { ...first, entrypointsFound: [], blockers: [], warnings: [] };
  for (const [i, root] of candidateRoots.entries()) {
    const label = relative(absRoot, root).replaceAll("\\", "/") || ".";
    const r = i === 0 ? first : await checkExtension(absRoot, root);
    merged.isWxtProject ||= r.isWxtProject;
    merged.entrypointsFound.push(...r.entrypointsFound.map((e) => `${label}: ${e}`));
    merged.blockers.push(...r.blockers.map((x) => `${label}: ${x}`));
    merged.warnings.push(...r.warnings.map((w) => `${label}: ${w}`));
  }
  merged.extensionRoot = first.extensionRoot ?? candidateRoots[0]!;
  merged.ready = merged.blockers.length === 0;
  merged.needsManualReview = merged.warnings.length > 0;
  merged.reviewChecklist = [...merged.warnings];
  return merged;
}

async function checkExtension(absRoot: string, extRoot: string): Promise<MigrationCheckReport> {

  const blockers: string[] = [];
  const warnings: string[] = [];
  let isWxtProject = false;

  const dirOverrides: { srcDir?: string; entrypointsDir?: string } = {};
  const pkgDirs = extRoot === absRoot ? [absRoot] : [absRoot, extRoot];
  for (const dir of pkgDirs) {
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    try {
      pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    } catch (err) {
      blockers.push(`${pkgPath} is not valid JSON (${err instanceof Error ? err.message : String(err)}); fix it before migrating.`);
      continue;
    }
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (allDeps.wxt) isWxtProject = true;

    for (const dep of Object.keys(allDeps)) {
      if (BUN_PLUGIN_REPLACEMENTS[dep]) {
        warnings.push(`\`${dep}\` detected; replace with \`${BUN_PLUGIN_REPLACEMENTS[dep]}\`.`);
      } else if (
        dep.startsWith("@wxt-dev/module-") &&
        dep !== "@wxt-dev/module-react" &&
        dep !== "@wxt-dev/module-svelte" &&
        dep !== "@wxt-dev/module-vue"
      ) {
        blockers.push(`Unsupported WXT module: ${dep}`);
      } else if (
        (dep.startsWith("vite-plugin-") || dep.startsWith("@vitejs/")) &&
        dep !== "@vitejs/plugin-react" &&
        dep !== "@vitejs/plugin-react-swc"
      ) {
        blockers.push(`Vite-only plugin requires adapter or removal: ${dep}`);
      } else if (dep === "wxt-dev/i18n" || dep === "@wxt-dev/i18n") {
        warnings.push("`@wxt-dev/i18n` detected; use built-in `i18n` helper from `extkit` / `#imports`.");
      }
    }
  }

  if (!existsSync(join(absRoot, "package.json")) && !existsSync(join(extRoot, "package.json"))) {
    warnings.push("No package.json found at root.");
  }

  for (const dir of pkgDirs) {
    const hasExtkitConfig = EXTKIT_CONFIG_FILES.some((cfgFile) => existsSync(join(dir, cfgFile)));
    // A migrated project keeps its old wxt.config for a while; the extkit config is the one that counts.
    if (hasExtkitConfig) continue;

    for (const file of WXT_CONFIG_FILES) {
      const full = join(dir, file);
      if (!existsSync(full)) continue;
      isWxtProject = true;
      // Comments and strings are not code: a hook named in a comment must not block the migration.
      const text = stripCommentsAndStrings(await readFile(full, "utf8"));
      const rawText = await readFile(full, "utf8");
      for (const key of ["srcDir", "entrypointsDir"] as const) {
        const m = new RegExp(`\\b${key}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`).exec(rawText);
        if (m?.[1]) dirOverrides[key] = m[1];
      }
      for (const [key, hint] of Object.entries(UNSUPPORTED_OPTIONS)) {
        if (new RegExp(`(^|[\\s,{])${key}\\s*:`, "m").test(text) || (key === "hooks" && /\bhooks\s*[:,]/.test(text))) {
          warnings.push(`${file} sets \`${key}\` (${hint}); it is not carried over automatically.`);
        }
      }
      if (/\bvite\s*:\s*(?:async\s*)?(?:\(|function|[A-Za-z_$])/.test(text)) {
        warnings.push(`${file} defines custom \`vite()\` hook - review plugins for Bun.build() compatibility.`);
      }
      for (const hook of [
        "configureServer",
        "transformIndexHtml",
        "generateBundle",
        "renderChunk",
        "handleHotUpdate",
      ]) {
        if (text.includes(hook)) {
          blockers.push(`${file} uses Vite/Rollup-only hook \`${hook}\` (not supported in Bun.build).`);
        }
      }
    }
  }

  // Scan source files for Vite-specific import query modifiers (?inline, ?worker, ?url)
  const viteQueryGlob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs,svelte,vue,astro,css,scss}");
  const foundQueries = new Set<string>();
  for await (const rel of viteQueryGlob.scan({ cwd: extRoot, onlyFiles: true })) {
    if (/(^|[\\/])(node_modules|\.output|\.extension|\.extkit|\.wxt|dist)[\\/]/.test(rel)) continue;
    const srcText = await readFile(join(extRoot, rel), "utf8");
    // Only a query inside an import path: `from "./a.css?inline"`, `import("./w?worker")`, `url("./a.png?url")`.
    for (const m of srcText.matchAll(/["'(][^"'()\n]*\?(inline|worker|sharedworker|url|raw|no-inline)(?:&[^"'()\n]*)?["')]/g)) foundQueries.add("?" + m[1]);
  }
  for (const q of foundQueries) {
    warnings.push(`Detected Vite import query \`${q}\`; verify asset/worker handling in Bun.build().`);
  }

  const srcBase = dirOverrides.srcDir ? resolve(extRoot, dirOverrides.srcDir) : existsSync(join(extRoot, "src", "entrypoints")) ? join(extRoot, "src") : extRoot;
  const epDir = dirOverrides.entrypointsDir ? resolve(srcBase, dirOverrides.entrypointsDir) : join(srcBase, "entrypoints");

  let entrypoints: Awaited<ReturnType<typeof discoverEntrypoints>> = [];
  if (existsSync(epDir)) {
    try {
      entrypoints = await discoverEntrypoints(epDir);
    } catch (err) {
      blockers.push(`Entrypoints could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!isWxtProject) warnings.push("No WXT dependency or wxt.config file was found, so this may not be a WXT project.");
  if (entrypoints.length === 0 && blockers.length === 0) {
    blockers.push("No standard entrypoints found in `entrypoints/` or monorepo sub-packages.");
  }

  return {
    rootDir: absRoot,
    ...(extRoot !== absRoot ? { extensionRoot: extRoot } : {}),
    isWxtProject,
    ready: blockers.length === 0,
    needsManualReview: warnings.length > 0,
    reviewChecklist: [...warnings],
    entrypointsFound: entrypoints.map((e) => `${e.kind}:${e.name}`),
    blockers,
    warnings,
  };
}
