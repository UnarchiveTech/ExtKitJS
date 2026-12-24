import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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
  const extRoot = candidateRoots[0] ?? absRoot;

  const blockers: string[] = [];
  const warnings: string[] = [];
  let isWxtProject = false;

  const pkgDirs = extRoot === absRoot ? [absRoot] : [absRoot, extRoot];
  for (const dir of pkgDirs) {
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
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
    const hasExtkitConfig = [
      "extkit.config.ts",
      "extkit.config.js",
      "extkit.config.mjs",
      "extkit.config.json",
      "extkit.config.jsonc",
    ].some((cfgFile) => existsSync(join(dir, cfgFile)));
    if (hasExtkitConfig) continue;

    for (const file of ["wxt.config.ts", "wxt.config.js", "wxt.config.mjs"]) {
      const full = join(dir, file);
      if (!existsSync(full)) continue;
      isWxtProject = true;
      const text = await readFile(full, "utf8");
      if (/\bvite\s*:\s*\(/.test(text)) {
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
  const viteQueryGlob = new Bun.Glob("**/*.{ts,tsx,js,jsx,svelte,vue}");
  const foundQueries = new Set<string>();
  for await (const rel of viteQueryGlob.scan({ cwd: extRoot, onlyFiles: true })) {
    if (rel.includes("node_modules") || rel.startsWith(".output") || rel.startsWith(".extension") || rel.startsWith("dist")) continue;
    const srcText = await readFile(join(extRoot, rel), "utf8");
    for (const q of ["?inline", "?worker", "?sharedworker"]) {
      if (srcText.includes(q)) foundQueries.add(q);
    }
  }
  for (const q of foundQueries) {
    warnings.push(`Detected Vite import query \`${q}\`; verify asset/worker handling in Bun.build().`);
  }

  const epDir = existsSync(join(extRoot, "src", "entrypoints"))
    ? join(extRoot, "src", "entrypoints")
    : join(extRoot, "entrypoints");

  const entrypoints = existsSync(epDir) ? await discoverEntrypoints(epDir) : [];
  if (entrypoints.length === 0) {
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
