import { existsSync, readFileSync } from "node:fs";
import { readDirSorted } from "../util/sorted-fs";
import { ensureExtkitDependency, ensureExtkitScripts, ensureSolidToolchain } from "./migrate-package";
import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateCjsBundle } from "../util/eval-bundle";

const REL_CHECK_EXTS = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cjs", ".css", ".json", "/index.ts", "/index.tsx", "/index.js"];

function rewriteRelativeRef(spec: string, fromDir: string, toDir: string): string {
  const absTarget = resolve(fromDir, spec);
  // TypeScript and Vite resolve `./main.js` to `./main.ts`, so a `.js` specifier is satisfied by its TS sibling.
  const tsSibling = absTarget.replace(/\.(m?)js(x?)$/, (_m, mod: string, x: string) => `.${mod}ts${x}`);
  const existsOnDisk =
    REL_CHECK_EXTS.some((ext) => existsSync(absTarget + ext)) || (tsSibling !== absTarget && existsSync(tsSibling));
  if (!existsOnDisk) return spec;
  let rel = relative(toDir, absTarget).replaceAll("\\", "/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

function rewriteRelativeRefs(
  content: string,
  fromDir: string,
  toDir: string,
  isHtml: boolean,
  publicDirs: string[] = [],
): string {
  if (resolve(fromDir) === resolve(toDir)) return content;
  if (isHtml) {
    return content.replace(
      /\b(src|href)\s*=\s*(["'])([^"']+)\2/gi,
      (full, attr: string, quote: string, val: string) => {
        if (
          !val ||
          val.startsWith("/") ||
          val.startsWith("#") ||
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(val)
        ) {
          return full;
        }
        // Vite serves files from its public dir at the site root, so `href="favicon.svg"` may name public/favicon.svg
        // even though nothing exists next to the page. Point those at the root, where ExtKitJS serves public/ too.
        const bare = val.replace(/^\.\//, "").split(/[?#]/)[0]!;
        if (
          !existsSync(resolve(fromDir, bare)) &&
          publicDirs.some((dir) => existsSync(join(dir, bare)))
        ) {
          return `${attr}=${quote}/${bare}${quote}`;
        }
        return `${attr}=${quote}${rewriteRelativeRef(val, fromDir, toDir)}${quote}`;
      },
    );
  }
  return content.replace(
    /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])(\.[^"']+)\2/g,
    (_full, prefix: string, quote: string, spec: string) =>
      `${prefix}${quote}${rewriteRelativeRef(spec, fromDir, toDir)}${quote}`,
  );
}
/** `package.json` fields the migrators read. */
interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  [key: string]: unknown;
}

/** Manifest fields the migrators move into `entrypoints/`; everything else passes through untouched. */
interface ManifestJson {
  background?: { service_worker?: string; scripts?: string[] };
  action?: { default_popup?: string };
  browser_action?: { default_popup?: string };
  options_ui?: { page?: string };
  options_page?: string;
  side_panel?: { default_path?: string };
  sidebar_action?: { default_panel?: string };
  chrome_url_overrides?: { newtab?: string };
  devtools_page?: string;
  content_scripts?: Array<{ js?: unknown; css?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}

import { isPlasmoProject } from "../compat/plasmo";

export type SourceFramework =
  | "wxt"
  | "plasmo"
  | "extension"
  | "crxjs"
  | "vite-web-extension"
  | "bedframe"
  | "webextension-toolbox"
  | "chrome-extension-boilerplate"
  | "parcel"
  | "rollup-chrome-extension";

export interface FrameworkDetectionResult {
  detected: SourceFramework | null;
  candidates: SourceFramework[];
}

export interface ExtensionJsMigrationAction {
  kind: "create" | "copy" | "transform";
  from?: string;
  to: string;
  description: string;
}

export interface ExtensionJsMigrateResult {
  rootDir: string;
  dryRun: boolean;
  isExtensionJs: boolean;
  actions: ExtensionJsMigrationAction[];
  warnings: string[];
}

function readPkg(rootDir: string): PackageJson | undefined {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as PackageJson;
  } catch {
    return undefined;
  }
}

export function isCrxjsProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.["@crxjs/vite-plugin"] || pkg?.devDependencies?.["@crxjs/vite-plugin"]) {
    return true;
  }
  for (const vf of ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]) {
    const vp = join(rootDir, vf);
    if (existsSync(vp) && readFileSync(vp, "utf8").includes("@crxjs/vite-plugin")) {
      return true;
    }
  }
  return false;
}

/** `.webextensiontoolboxrc` fields that affect migration (`src` defaults to `app`). */
export function readToolboxRc(rootDir: string): { src?: string; config?: string } {
  try {
    const rc = JSON.parse(readFileSync(join(rootDir, ".webextensiontoolboxrc"), "utf8")) as Record<string, unknown>;
    return {
      ...(typeof rc["src"] === "string" ? { src: rc["src"] } : {}),
      ...(typeof rc["config"] === "string" ? { config: rc["config"] } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * chrome-extension-boilerplate-react-vite (and its forks): a pnpm/turbo monorepo with `chrome-extension/manifest.ts`,
 * one folder per page under `pages/` and shared `packages/*`.
 */
export function isBoilerplateProject(rootDir: string): boolean {
  return (
    existsSync(join(rootDir, "chrome-extension", "manifest.ts")) &&
    existsSync(join(rootDir, "pages")) &&
    existsSync(join(rootDir, "packages", "vite-config"))
  );
}

/** The project's `rollup.config.*`, if it has one. */
export function findRollupConfig(rootDir: string): string | undefined {
  return ["js", "mjs", "cjs", "ts", "mts"].map((e) => join(rootDir, `rollup.config.${e}`)).find((f) => existsSync(f));
}

/**
 * rollup-plugin-chrome-extension: the dependency, or a rollup config that calls `chromeExtension(` (the plugin's export;
 * the CRXJS Vite plugin is `crx(`).
 */
export function isRollupExtensionProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.["rollup-plugin-chrome-extension"] || pkg?.devDependencies?.["rollup-plugin-chrome-extension"]) return true;
  const config = findRollupConfig(rootDir);
  try {
    return config !== undefined && /\bchromeExtension\s*\(/.test(readFileSync(config, "utf8"));
  } catch {
    return false;
  }
}

/** The `.parcelrc` of a project: whether it exists, and whether it does more than extend the web-extension config. */
export function parcelParcelrc(rootDir: string): { exists: boolean; custom: boolean } {
  const file = join(rootDir, ".parcelrc");
  if (!existsSync(file)) return { exists: false, custom: false };
  try {
    const rc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    return { exists: true, custom: Object.keys(rc).some((k) => k !== "extends") || (rc["extends"] !== undefined && rc["extends"] !== "@parcel/config-webextension") };
  } catch {
    return { exists: true, custom: true };
  }
}

/** The manifest a project's `parcel build|watch|serve <manifest.json>` script builds (Parcel's entry), if it names one. */
export function findParcelManifest(rootDir: string): string | undefined {
  const pkg = readPkg(rootDir);
  for (const cmd of Object.values(pkg?.scripts ?? {})) {
    if (typeof cmd !== "string") continue;
    for (const m of cmd.matchAll(/\bparcel\s+(?:build|watch|serve)\b([^&|;]*)/g)) {
      const entry = m[1]!.split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, "")).find((t) => /manifest\.json$/.test(t));
      if (entry && existsSync(resolve(rootDir, entry))) return resolve(rootDir, entry);
    }
  }
  return ["src/manifest.json", "manifest.json"].map((f) => join(rootDir, f)).find((f) => existsSync(f));
}

/** Parcel's web-extension setup: its config package, an `.parcelrc` extending it, or a `parcel` script building a manifest. */
export function isParcelProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.["@parcel/config-webextension"] || pkg?.devDependencies?.["@parcel/config-webextension"]) return true;
  try {
    if (JSON.parse(readFileSync(join(rootDir, ".parcelrc"), "utf8"))?.extends === "@parcel/config-webextension") return true;
  } catch { /* no usable .parcelrc */ }
  return Object.values(pkg?.scripts ?? {}).some(
    (cmd) => typeof cmd === "string" && /\bparcel\s+(?:build|watch|serve)\b[^&|;]*manifest\.json/.test(cmd),
  );
}

export function isToolboxProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  return Boolean(
    pkg?.dependencies?.["@webextension-toolbox/webextension-toolbox"] ||
      pkg?.devDependencies?.["@webextension-toolbox/webextension-toolbox"] ||
      pkg?.dependencies?.["webextension-toolbox"] ||
      pkg?.devDependencies?.["webextension-toolbox"] ||
      existsSync(join(rootDir, ".webextensiontoolboxrc")),
  );
}

export function isViteWebExtProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.["vite-plugin-web-extension"] || pkg?.devDependencies?.["vite-plugin-web-extension"]) {
    return true;
  }
  for (const vf of ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]) {
    const vp = join(rootDir, vf);
    if (existsSync(vp) && readFileSync(vp, "utf8").includes("vite-plugin-web-extension")) {
      return true;
    }
  }
  return false;
}

export function isBedframeProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (
    pkg?.dependencies?.["@bedframe/core"] ||
    pkg?.devDependencies?.["@bedframe/core"] ||
    pkg?.dependencies?.["@bedframe/cli"] ||
    pkg?.devDependencies?.["@bedframe/cli"]
  ) {
    return true;
  }
  return [
    "bedframe.config.ts",
    "bedframe.config.js",
    join("src", "_config", "bedframe.config.ts"),
    join("src", "_config", "bedframe.config.js"),
  ].some((p) => existsSync(join(rootDir, p)));
}

/**
 * Upgrades an MV2 manifest object to MV3 (`browser_action` -> `action`,
 * host permissions split, `web_accessible_resources` object array, `extension_pages` CSP).
 */
export function upgradeManifestMv2ToMv3(raw: ManifestJson): ManifestJson {
  const out: ManifestJson = { ...raw, manifest_version: 3 };
  if (out.browser_action && !out.action) {
    out.action = out.browser_action;
  }
  delete out.browser_action;
  if (out.page_action && !out.action) {
    out.action = out.page_action;
  }
  delete out.page_action;

  if (Array.isArray(out.permissions)) {
    const apiPerms: string[] = [];
    const hostPerms: string[] = Array.isArray(out.host_permissions) ? [...out.host_permissions] : [];
    for (const p of out.permissions) {
      if (typeof p === "string" && (p.includes("://") || p === "<all_urls>")) {
        if (!hostPerms.includes(p)) hostPerms.push(p);
      } else if (typeof p === "string") {
        apiPerms.push(p);
      }
    }
    out.permissions = apiPerms;
    if (hostPerms.length > 0) out.host_permissions = hostPerms;
  }

  if (
    Array.isArray(out.web_accessible_resources) &&
    out.web_accessible_resources.length > 0 &&
    typeof out.web_accessible_resources[0] === "string"
  ) {
    out.web_accessible_resources = [
      { resources: out.web_accessible_resources, matches: ["<all_urls>"] },
    ];
  }

  if (typeof out.content_security_policy === "string") {
    out.content_security_policy = { extension_pages: out.content_security_policy };
  }

  return out;
}

export function detectExtensionJsRspackWarning(rootDir: string): string | undefined {
  const absRoot = resolve(rootDir);
  for (const f of ["extension.config.js", "extension.config.mjs", "extension.config.cjs", "extension.config.ts"]) {
    const p = join(absRoot, f);
    if (!existsSync(p)) continue;
    try {
      const txt = readFileSync(p, "utf8");
      if (/\bconfig\s*[:(]|\brspack\b/.test(txt)) {
        return (
          `[extkit/extension.js] Detected custom Rspack hook in "${f}". ` +
          `Rspack-specific plugins/loaders are not executed by Bun.build; port custom transforms to extkit.config.ts plugins or set bundler: "vite".`
        );
      }
    } catch { /* ignore */ }
  }
  return undefined;
}

export function isExtensionJsProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.extension || pkg?.devDependencies?.extension) return true;
  if (
    ["extension.config.js", "extension.config.mjs", "extension.config.cjs", "extension.config.ts"].some((f) =>
      existsSync(join(rootDir, f)),
    )
  ) {
    return true;
  }
  const manifestPath = join(rootDir, "manifest.json");
  if (existsSync(manifestPath) && !existsSync(join(rootDir, "entrypoints")) && !existsSync(join(rootDir, "src", "entrypoints"))) {
    return true;
  }
  return false;
}

/**
 * Resolves the extension package root when given a monorepo root
 * (e.g. `apps/extension`, `packages/extension`, `extension`, or `wxt`).
 */
export function resolveExtensionPackageRoot(rootDir = process.cwd()): string {
  const absRoot = resolve(rootDir);
  const hasRootExt = (dir: string) =>
    ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"].some((f) =>
      existsSync(join(dir, f)),
    ) ||
    existsSync(join(dir, "entrypoints")) ||
    existsSync(join(dir, "src", "entrypoints")) ||
    isPlasmoProject(dir) ||
    isCrxjsProject(dir) ||
    isExtensionJsProject(dir) ||
    isToolboxProject(dir) ||
    isBoilerplateProject(dir) ||
    isParcelProject(dir) ||
    isRollupExtensionProject(dir);

  if (hasRootExt(absRoot)) return absRoot;

  const directSubs = ["extension", "wxt", "ext"];
  for (const sub of directSubs) {
    const candidate = join(absRoot, sub);
    if (existsSync(candidate) && hasRootExt(candidate)) return candidate;
  }
  for (const parent of ["apps", "packages", "extensions"]) {
    const parentDir = join(absRoot, parent);
    if (!existsSync(parentDir)) continue;
    try {
      for (const entry of readDirSorted(parentDir)) {
        if (!entry.isDirectory()) continue;
        const candidate = join(parentDir, entry.name);
        if (hasRootExt(candidate)) return candidate;
      }
    } catch { /* ignore */ }
  }
  return absRoot;
}

/**
 * Auto-detects whether `rootDir` is a WXT, Plasmo, or Extension.js project.
 * Returns `detected: null` when none or multiple frameworks match unambiguously.
 */
export function detectSourceFramework(rootDir = process.cwd()): FrameworkDetectionResult {
  const absRoot = resolveExtensionPackageRoot(rootDir);
  const pkg = readPkg(absRoot);
  const candidates: SourceFramework[] = [];

  const hasExplicitWxt =
    Boolean(pkg?.dependencies?.wxt || pkg?.devDependencies?.wxt) ||
    ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"].some((f) =>
      existsSync(join(absRoot, f)),
    );
  const hasEntrypointsDir =
    existsSync(join(absRoot, "entrypoints")) ||
    existsSync(join(absRoot, "src", "entrypoints"));
  if (hasExplicitWxt || hasEntrypointsDir) candidates.push("wxt");

  if (isPlasmoProject(absRoot)) candidates.push("plasmo");
  if (isCrxjsProject(absRoot)) {
    // A CRXJS repo may organize its own files under `src/entrypoints/`; don't let the folder-only heuristic make detection ambiguous.
    if (!hasExplicitWxt && hasEntrypointsDir) {
      const idx = candidates.indexOf("wxt");
      if (idx !== -1) candidates.splice(idx, 1);
    }
    candidates.push("crxjs");
  }
  else if (isViteWebExtProject(absRoot)) candidates.push("vite-web-extension");
  else if (isBedframeProject(absRoot)) candidates.push("bedframe");
  else if (isToolboxProject(absRoot)) candidates.push("webextension-toolbox");
  else if (isBoilerplateProject(absRoot)) candidates.push("chrome-extension-boilerplate");
  else if (isParcelProject(absRoot)) candidates.push("parcel");
  else if (isRollupExtensionProject(absRoot)) candidates.push("rollup-chrome-extension");
  else if (isExtensionJsProject(absRoot)) candidates.push("extension");

  return {
    detected: candidates.length === 1 ? candidates[0]! : null,
    candidates,
  };
}

/**
 * Resolves Extension.js browser-prefixed keys (`chromium:action`, `firefox:permissions`) to the Chromium variant,
 * at every depth: Extension.js also prefixes nested keys such as `background.chromium:service_worker`.
 */
/**
 * vite-plugin-web-extension marks browser-specific parts with a `{{vendor}}.` prefix, on keys
 * (`{{chrome}}.action`) and on array items (`"{{firefox}}.<all_urls>"`). `chrome` and `mv3` apply to the Chromium MV3
 * build ExtKitJS migrates to; everything else is dropped and, when `dropped` is given, recorded as "vendor: path".
 */
const VITE_PLUGIN_PREFIX = /^\{\{([a-z0-9_]+)\}\}\.(.+)$/i;
const KEPT_VITE_PREFIXES = new Set(["chrome", "mv3"]);

function stripPrefixedManifestKeys(raw: ManifestJson, dropped?: string[], path = ""): ManifestJson {
  const resolve = (value: unknown, at: string): unknown => {
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      for (const item of value) {
        const prefixed = typeof item === "string" ? VITE_PLUGIN_PREFIX.exec(item) : null;
        if (prefixed) {
          if (KEPT_VITE_PREFIXES.has(prefixed[1]!.toLowerCase())) items.push(prefixed[2]);
          else dropped?.push(`${prefixed[1]!.toLowerCase()}: ${at} "${prefixed[2]}"`);
        } else {
          items.push(resolve(item, at));
        }
      }
      return items;
    }
    if (value && typeof value === "object") return stripPrefixedManifestKeys(value as ManifestJson, dropped, at);
    return value;
  };
  const clean: ManifestJson = {};
  for (const [k, v] of Object.entries(raw)) {
    const vitePrefixed = VITE_PLUGIN_PREFIX.exec(k);
    if (vitePrefixed) {
      const bare = vitePrefixed[2]!;
      const at = path ? `${path}.${bare}` : bare;
      if (KEPT_VITE_PREFIXES.has(vitePrefixed[1]!.toLowerCase())) clean[bare] ??= resolve(v, at);
      else dropped?.push(`${vitePrefixed[1]!.toLowerCase()}: ${at}`);
      continue;
    }
    const colon = k.indexOf(":");
    if (colon > 0) {
      const prefix = k.slice(0, colon).toLowerCase();
      const bare = k.slice(colon + 1);
      if (prefix === "chromium" || prefix === "chrome") {
        clean[bare] ??= resolve(v, path ? `${path}.${bare}` : bare);
      }
      continue;
    }
    clean[k] = resolve(v, path ? `${path}.${k}` : k);
  }
  return clean;
}

/**
 * Migrates an Extension.js / raw `manifest.json` project into `entrypoints/` + `extkit.config.ts`.
 */
export async function migrateExtensionJsProject(
  rootDir = process.cwd(),
  options: {
    dryRun?: boolean;
    mv2ToMv3?: boolean;
    manifestOverride?: ManifestJson | undefined;
    baseRootOverride?: string | undefined;
    /** vite-plugin-web-extension: fill name/version/description from package.json (its usual `generateManifest`). */
    manifestDefaultsFromPackage?: boolean;
    /** Names the content-script entrypoint for a manifest `js` path (default: the file name). */
    contentScriptName?: (jsFile: string) => string;
  } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const isExtensionJs = isExtensionJsProject(absRoot);
  const actions: ExtensionJsMigrationAction[] = [];
  const warnings: string[] = [];
  const rspackWarn = detectExtensionJsRspackWarning(absRoot);
  if (rspackWarn) warnings.push(rspackWarn);

  const manifestPath = existsSync(join(absRoot, "manifest.json"))
    ? join(absRoot, "manifest.json")
    : join(absRoot, "src", "manifest.json");
  const baseRoot = options.baseRootOverride ?? dirname(manifestPath);
  let rawManifest: ManifestJson = {};
  if (options.manifestOverride) {
    rawManifest = options.manifestOverride;
  } else if (existsSync(manifestPath)) {
    try {
      rawManifest = JSON.parse(await readFile(manifestPath, "utf8")) as ManifestJson;
    } catch {
      warnings.push("Failed to parse manifest.json; generating empty extkit.config.ts manifest.");
    }
  } else {
    warnings.push("No manifest.json found; scanning Extension.js conventions anyway.");
  }

  const droppedForOtherBrowsers: string[] = [];
  const stripped = stripPrefixedManifestKeys(rawManifest, droppedForOtherBrowsers);
  if (options.manifestDefaultsFromPackage) {
    const pkg = readPkg(absRoot) as { name?: string | undefined; version?: string; description?: string | undefined } | undefined;
    stripped["name"] ??= pkg?.name;
    stripped["version"] ??= pkg?.version;
    if (pkg?.description) stripped["description"] ??= pkg.description;
    for (const key of ["name", "version"]) if (stripped[key] === undefined) delete stripped[key];
  }
  // ExtKitJS derives these per browser (manifest version, toolbar action, background form) on its own.
  const derivedForOtherBrowsers = droppedForOtherBrowsers.filter(
    (d) => !/: (manifest_version|action|browser_action|background(\.(service_worker|scripts))?)$/.test(d),
  );
  if (derivedForOtherBrowsers.length > 0) {
    warnings.push(
      `Browser-specific manifest entries were left out of the shared config (${derivedForOtherBrowsers.join("; ")}). ` +
        `Port them with \`manifest: ({ browser }) => ...\` in extkit.config.ts if they matter.`,
    );
  }
  const cleanManifest = options.mv2ToMv3 ? upgradeManifestMv2ToMv3(stripped) : stripped;
  const entryHandledKeys = new Set([
    "$schema",
    "manifest_version",
    "background",
    "action",
    "browser_action",
    "options_ui",
    "options_page",
    "side_panel",
    "sidebar_action",
    "chrome_url_overrides",
    "devtools_page",
    "content_scripts",
  ]);
  const configManifest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cleanManifest)) {
    if (!entryHandledKeys.has(k)) configManifest[k] = v;
  }
  // The popup page becomes an entrypoint, but the rest of the toolbar action (title, icons) has no entrypoint to
  // live in, so it stays in the config manifest.
  for (const key of ["action", "browser_action"] as const) {
    const { default_popup: _popup, ...rest } = cleanManifest[key] ?? {};
    if (Object.keys(rest).length > 0) {
      configManifest["action"] ??= rest;
    }
  }

  // Only `newtab` has an entrypoint kind. A history or bookmarks page override stays in the config manifest, and its page
  // is copied as an unlisted page of the same name so the file the manifest names exists in the build.
  const otherOverrides = Object.entries(cleanManifest.chrome_url_overrides ?? {}).filter(([k, v]) => k !== "newtab" && typeof v === "string");
  if (otherOverrides.length > 0) configManifest["chrome_url_overrides"] = Object.fromEntries(otherOverrides.map(([k]) => [k, `${k}.html`]));

  const configOut = join(absRoot, "extkit.config.ts");
  if (!existsSync(configOut)) {
    const hasLocalExtkit = existsSync(join(absRoot, "node_modules", "extkitjs"));
    const header = hasLocalExtkit
      ? `import { defineConfig } from "extkitjs";\n\n`
      : `const defineConfig = <T,>(c: T): T => c;\n\n`;
    const code = `${header}export default defineConfig({\n  manifest: ${JSON.stringify(configManifest, null, 2)},\n});\n`;
    actions.push({ kind: "create", to: configOut, description: "Generate extkit.config.ts from manifest.json" });
    if (!dryRun) await writeFile(configOut, code, "utf8");
  }

  const outEntryDir = join(absRoot, "entrypoints");
  if (!dryRun) await mkdir(outEntryDir, { recursive: true });

  const copyEntry = async (relSrc: string | undefined, destName: string, description: string) => {
    if (!relSrc) return;
    const src = existsSync(join(baseRoot, relSrc)) ? join(baseRoot, relSrc) : join(absRoot, relSrc);
    if (!existsSync(src)) return;
    const dest = join(outEntryDir, destName);
    if (existsSync(dest)) return;
    actions.push({ kind: "copy", from: src, to: dest, description });
    if (!dryRun) {
      await mkdir(dirname(dest), { recursive: true });
      const isHtml = /\.(html|htm)$/i.test(src);
      const isTextCode = isHtml || /\.(ts|tsx|js|jsx|mts|mjs|css)$/i.test(src);
      if (isTextCode) {
        const raw = await readFile(src, "utf8");
        const rewritten = isHtml || !src.endsWith(".css")
          ? rewriteRelativeRefs(raw, dirname(src), dirname(dest), isHtml, [join(absRoot, "public"), join(baseRoot, "public")])
          : raw;
        await writeFile(dest, rewritten, "utf8");
      } else {
        await copyFile(src, dest);
      }
    }
  };

  const bgPath = cleanManifest.background?.service_worker ?? cleanManifest.background?.scripts?.[0];
  if (typeof bgPath === "string") {
    const ext = bgPath.slice(bgPath.lastIndexOf("."));
    await copyEntry(bgPath, `background${ext}`, `Migrate background entrypoint -> entrypoints/background${ext}`);
  }

  const uiMappings: Array<[unknown, string]> = [
    [cleanManifest.action?.default_popup ?? cleanManifest.browser_action?.default_popup, "popup"],
    [cleanManifest.options_ui?.page ?? cleanManifest.options_page, "options"],
    [cleanManifest.side_panel?.default_path ?? cleanManifest.sidebar_action?.default_panel, "sidepanel"],
    [cleanManifest.chrome_url_overrides?.newtab, "newtab"],
    [cleanManifest.devtools_page, "devtools"],
  ];
  for (const [rawPath, kind] of uiMappings) {
    if (typeof rawPath !== "string") continue;
    const ext = rawPath.slice(rawPath.lastIndexOf("."));
    await copyEntry(rawPath, `${kind}${ext}`, `Migrate ${kind} entrypoint -> entrypoints/${kind}${ext}`);
  }
  for (const [k, v] of otherOverrides) await copyEntry(v as string, `${k}.html`, `Migrate ${k} page override -> entrypoints/${k}.html`);

  if (Array.isArray(cleanManifest.content_scripts)) {
    let idx = 0;
    for (const cs of cleanManifest.content_scripts) {
      const jsFiles = Array.isArray(cs?.js) ? cs.js : [];
      const cssFiles = Array.isArray(cs?.css) ? cs.css : [];
      const copiedCssImports: string[] = [];

      for (const cssFile of cssFiles) {
        if (typeof cssFile !== "string") continue;
        const cssSrc = existsSync(join(baseRoot, cssFile)) ? join(baseRoot, cssFile) : join(absRoot, cssFile);
        if (!existsSync(cssSrc)) continue;
        const cssDestName = `${idx}-${basename(cssFile)}`;
        const cssDest = join(outEntryDir, cssDestName);
        if (!existsSync(cssDest)) {
          actions.push({
            kind: "copy",
            from: cssSrc,
            to: cssDest,
            description: `Copy content script CSS -> entrypoints/${cssDestName}`,
          });
          if (!dryRun) await copyFile(cssSrc, cssDest);
        }
        copiedCssImports.push(`import "./${cssDestName}";`);
      }

      const matches = Array.isArray(cs?.matches) ? cs.matches : ["<all_urls>"];
      const propLines = [`  matches: ${JSON.stringify(matches)},`];
      if (Array.isArray(cs?.exclude_matches) && cs.exclude_matches.length > 0) {
        propLines.push(`  excludeMatches: ${JSON.stringify(cs.exclude_matches)},`);
      }
      if (Array.isArray(cs?.include_globs) && cs.include_globs.length > 0) {
        propLines.push(`  includeGlobs: ${JSON.stringify(cs.include_globs)},`);
      }
      if (Array.isArray(cs?.exclude_globs) && cs.exclude_globs.length > 0) {
        propLines.push(`  excludeGlobs: ${JSON.stringify(cs.exclude_globs)},`);
      }
      if (cs?.run_at) propLines.push(`  runAt: ${JSON.stringify(cs.run_at)},`);
      if (typeof cs?.all_frames === "boolean") propLines.push(`  allFrames: ${JSON.stringify(cs.all_frames)},`);
      if (cs?.world) propLines.push(`  world: ${JSON.stringify(cs.world)},`);

      // A block with only `css` has no script to hang the styles on: a script with an empty `main` carries them.
      if (jsFiles.length === 0 && copiedCssImports.length > 0) {
        const cssName = `${basename(String(cssFiles[0]), extname(String(cssFiles[0])))}-style`;
        const dest = join(outEntryDir, `${cssName}.content.ts`);
        if (!existsSync(dest)) {
          actions.push({
            kind: "create",
            to: dest,
            description: `Create entrypoints/${cssName}.content.ts for the css-only content script`,
          });
          if (!dryRun) {
            await writeFile(
              dest,
              `import { defineContentScript } from "extkitjs/client";\n${copiedCssImports.join("\n")}\n\nexport default defineContentScript({\n${propLines.join("\n")}\n  main() {},\n});\n`,
              "utf8",
            );
          }
        }
      }

      let attachedCss = false;
      for (const jsFile of jsFiles) {
        if (typeof jsFile !== "string") continue;
        const src = existsSync(join(baseRoot, jsFile)) ? join(baseRoot, jsFile) : join(absRoot, jsFile);
        if (!existsSync(src)) continue;
        const ext = jsFile.slice(jsFile.lastIndexOf("."));
        const stem = options.contentScriptName?.(jsFile) ?? basename(jsFile, ext).replace(/\.content$/, "");
        const name = options.contentScriptName || idx === 0 ? stem : `${stem}-${idx}`;
        idx++;
        const dest = join(outEntryDir, `${name}.content${ext}`);
        if (existsSync(dest)) continue;
        const rawCode = rewriteRelativeRefs(await readFile(src, "utf8"), dirname(src), dirname(dest), false);
        const cssHeader = !attachedCss && copiedCssImports.length > 0 ? `${copiedCssImports.join("\n")}\n` : "";
        attachedCss = true;
        let wrapped: string;
        if (/\bdefineContentScript\b/.test(rawCode)) {
          wrapped = `${cssHeader}${rawCode}`;
        } else {
          const hoistedImports: string[] = [];
          const bodyLines: string[] = [];
          let inMultiLineImport = false;
          for (const line of rawCode.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (inMultiLineImport) {
              hoistedImports.push(line);
              if (trimmed.includes("from ") || trimmed.endsWith(";")) {
                inMultiLineImport = false;
              }
            } else if (/^import\b/.test(trimmed)) {
              hoistedImports.push(line);
              if (!trimmed.includes("from ") && !/^import\s+["'`]/.test(trimmed) && !trimmed.endsWith(";")) {
                inMultiLineImport = true;
              }
            } else {
              bodyLines.push(line);
            }
          }
          const importsBlock =
            hoistedImports.length > 0 ? `${hoistedImports.join("\n")}\n` : "";
          let bodyText = bodyLines.join("\n");
          let defaultCallLine = "";
          const namedDefaultFn = bodyText.match(/^\s*export\s+default\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/m);
          if (namedDefaultFn) {
            bodyText = bodyText.replace(
              /^(\s*)export\s+default\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/m,
              "$1$2function $3(",
            );
            defaultCallLine = `\n    return ${namedDefaultFn[2]}();`;
          } else if (/^\s*export\s+default\s+(async\s+)?function\s*\(/m.test(bodyText)) {
            bodyText = bodyText.replace(
              /^(\s*)export\s+default\s+(async\s+)?function\s*\(/m,
              "$1const __extkitDefaultMain = $2function(",
            );
            defaultCallLine = `\n    return __extkitDefaultMain();`;
          } else if (/^\s*export\s+default\b/m.test(bodyText)) {
            bodyText = bodyText.replace(/^(\s*)export\s+default\s+/m, "$1const __extkitDefaultMain = ");
            defaultCallLine = `\n    return typeof __extkitDefaultMain === "function" ? __extkitDefaultMain() : __extkitDefaultMain;`;
          }
          bodyText = bodyText
            .replace(/^\s*export\s*\{\s*\}\s*;?\s*$/gm, "")
            .replace(/^(\s*)export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "$1");
          const bodyIndented = bodyText.split(/\r?\n/).map((l) => `    ${l}`).join("\n");
          const isAsyncMain = /\bawait\b/.test(bodyText);
          const mainSig = isAsyncMain ? "async main()" : "main()";
          wrapped = `import { defineContentScript } from "extkitjs/client";\n${cssHeader}${importsBlock}\nexport default defineContentScript({\n${propLines.join("\n")}\n  ${mainSig} {\n${bodyIndented}${defaultCallLine}\n  },\n});\n`;
        }
        actions.push({
          kind: "transform",
          from: src,
          to: dest,
          description: `Migrate content script -> entrypoints/${name}.content${ext}`,
        });
        if (!dryRun) await writeFile(dest, wrapped, "utf8");
      }
    }
  }

  // Icons and other images the manifest points at live next to manifest.json in the source layout. ExtKitJS serves
  // them from public/, so copy each referenced image there, keeping its manifest-relative path.
  const referencedImages = new Set<string>();
  const collectImages = (value: unknown) => {
    if (typeof value === "string") {
      if (/\.(png|jpe?g|gif|svg|ico|webp)$/i.test(value) && !/^([a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(value)) {
        referencedImages.add(value);
      }
    } else if (Array.isArray(value)) {
      value.forEach(collectImages);
    } else if (value && typeof value === "object") {
      Object.values(value).forEach(collectImages);
    }
  };
  collectImages(cleanManifest);
  for (const rel of referencedImages) {
    const src = [join(baseRoot, rel), join(absRoot, rel)].find((p) => existsSync(p));
    const dest = join(absRoot, "public", rel);
    // A `public/...` reference already points into the public folder (the CRXJS convention): nothing to move.
    if (rel.replaceAll("\\", "/").startsWith("public/")) continue;
    if (!src || existsSync(dest) || resolve(src) === resolve(dest)) continue;
    actions.push({ kind: "copy", from: src, to: dest, description: `Copy manifest asset ${rel} -> public/${rel}` });
    if (!dryRun) {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(src, dest);
    }
  }

  if (!actions.some((a) => a.to.replaceAll("\\", "/").includes("/entrypoints/"))) {
    warnings.push(
      "No entrypoints (background, popup, options, content scripts, ...) were found in the manifest, so there is " +
        "nothing for ExtKitJS to build. Browser themes and manifest-only extensions are not supported; add at least " +
        "one file under entrypoints/.",
    );
  }

  if (actions.length > 0) {
    const dep = await ensureExtkitDependency(absRoot, dryRun);
    if (dep) actions.push(dep);
    const solid = await ensureSolidToolchain(absRoot, dryRun);
    if (solid) actions.push(solid);
    const scripts = await ensureExtkitScripts(absRoot, dryRun);
    if (scripts) actions.push(scripts);
  }

  return {
    rootDir: absRoot,
    dryRun,
    isExtensionJs,
    actions,
    warnings,
  };
}

async function evaluateCrxjsManifestConfig(
  configPath: string,
): Promise<ManifestJson | undefined> {
  const tmpOut = join(dirname(configPath), ".extkit-crxjs-eval");
  try {
    const res = await Bun.build({
      entrypoints: [configPath],
      outdir: tmpOut,
      target: "bun",
      format: "esm",
      // The bundled file sits inside `.extkit-crxjs-eval/`, one level below `configPath`.
      define: { "import.meta.url": JSON.stringify(pathToFileURL(configPath).href) },
      plugins: [
        {
          name: "extkit-crxjs-shim",
          setup(builder) {
            builder.onResolve({ filter: /^@crxjs\/vite-plugin$/ }, () => ({
              path: "@crxjs/vite-plugin",
              namespace: "crxjs-shim",
            }));
            builder.onLoad({ filter: /.*/, namespace: "crxjs-shim" }, () => ({
              contents: `export const defineManifest = (v) => typeof v === "function" ? v({ mode: "production", command: "build" }) : v;
export const crx = () => ({ name: "crx" });
`,
              loader: "js",
            }));
          },
        },
      ],
    });
    if (!res.success || !res.outputs[0]) return undefined;
    const mod = (await import(`${res.outputs[0].path}?t=${Date.now()}`)) as {
      default?: unknown;
    };
    const val = typeof mod.default === "function"
      ? await mod.default({ mode: "production", command: "build" })
      : mod.default;
    return val && typeof val === "object" ? (val as ManifestJson) : undefined;
  } catch {
    return undefined;
  } finally {
    await rm(tmpOut, { recursive: true, force: true }).catch(() => {});
  }
}

async function rewriteToolScripts(
  absRoot: string,
  dryRun: boolean,
  tool: "vite" | "bedframe",
  actions: ExtensionJsMigrationAction[],
): Promise<void> {
  const pkgPath = join(absRoot, "package.json");
  if (!existsSync(pkgPath)) return;
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { scripts?: Record<string, string> };
    if (!pkg.scripts) return;
    let changed = false;
    const nextScripts: Record<string, string> = {};
    for (const [k, cmd] of Object.entries(pkg.scripts)) {
      let next = cmd;
      if (tool === "vite") {
        if (/\bvite\s+build\b/.test(next)) next = next.replace(/\bvite\s+build\b/g, "extkit build");
        if (/\bvite\s+dev\b/.test(next)) next = next.replace(/\bvite\s+dev\b/g, "extkit dev");
        // A bare `vite` is the dev server, also after `&&`/`;` and behind env assignments (`pnpm i && TARGET=x vite`).
        next = next.replace(
          /(^|&&\s*|;\s*)((?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)(?:(?:bunx|npx)\s+)?vite(?=\s*(?:$|&&|;|\s--))/g,
          "$1$2extkit dev",
        );
        // vite-plugin-web-extension demos pick the browser with TARGET=<browser>; ExtKitJS takes -b <browser>.
        next = next.replace(/\bTARGET=([a-z]+)\s+(extkit\s+(?:dev|build))\b/g, "$2 -b $1");
      } else {
        next = next
          .replace(/\bbedframe\s+build\b/g, "extkit build")
          .replace(/\bbedframe\s+dev\b/g, "extkit dev")
          .replace(/\bbedframe\s+zip\b/g, "extkit pack")
          .replace(/\bbedframe\s+publish\b/g, "extkit publish");
      }
      if (next !== cmd) changed = true;
      nextScripts[k] = next;
    }
    if (changed) {
      actions.push({
        kind: "transform",
        from: pkgPath,
        to: pkgPath,
        description: `Update package.json scripts from ${tool} to extkit`,
      });
      if (!dryRun) {
        pkg.scripts = nextScripts;
        await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
      }
    }
  } catch { /* ignore */ }
}

/**
 * Migrates a `@crxjs/vite-plugin` project (`manifest.json` or `manifest.config.ts`)
 * into `entrypoints/` + `extkit.config.ts` and updates `vite` scripts in `package.json`.
 */
function findCrxjsJsonManifest(absRoot: string): { path: string; rootDir: string } | undefined {
  const viteFiles = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"];
  let viteRoot = "";
  let importedPath: string | undefined;
  for (const name of viteFiles) {
    const file = join(absRoot, name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const rootMatch =
      /\broot\s*:\s*(?:path\.)?resolve\s*\(\s*__dirname\s*,\s*["']([^"']+)["']\s*\)/.exec(text) ??
      /\broot\s*:\s*["']([^"']+)["']/.exec(text);
    if (rootMatch?.[1]) viteRoot = rootMatch[1];
    const impMatch =
      /\bimport\s+manifest\s+from\s+["']([^"']+\.json)["']/.exec(text) ??
      /\bimport\s+\w+\s+from\s+["']([^"']*manifest[^"']*\.json)["']/.exec(text);
    if (impMatch?.[1]) {
      const candidate = resolve(dirname(file), impMatch[1]);
      if (existsSync(candidate)) {
        importedPath = candidate;
        break;
      }
    }
  }
  const fallback = [join(absRoot, "manifest.chrome.json"), join(absRoot, "src", "manifest.chrome.json")].find((p) =>
    existsSync(p),
  );
  const found = importedPath ?? fallback;
  if (!found) return undefined;
  const resolvedRoot = viteRoot && existsSync(resolve(absRoot, viteRoot)) ? resolve(absRoot, viteRoot) : dirname(found);
  return { path: found, rootDir: resolvedRoot };
}

export async function migrateCrxjsProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  let manifestOverride: ManifestJson | undefined;
  let baseRootOverride: string | undefined;
  const extraActions: ExtensionJsMigrationAction[] = [];

  if (!existsSync(join(absRoot, "manifest.json")) && !existsSync(join(absRoot, "src", "manifest.json"))) {
    const configCandidates = [
      join(absRoot, "manifest.config.ts"),
      join(absRoot, "manifest.config.mts"),
      join(absRoot, "manifest.config.js"),
      join(absRoot, "manifest.config.mjs"),
      join(absRoot, "src", "manifest.config.ts"),
      join(absRoot, "src", "manifest.config.js"),
      join(absRoot, "manifest.ts"),
      join(absRoot, "manifest.mts"),
      join(absRoot, "manifest.js"),
      join(absRoot, "manifest.mjs"),
      join(absRoot, "src", "manifest.ts"),
      join(absRoot, "src", "manifest.mts"),
      join(absRoot, "src", "manifest.js"),
      join(absRoot, "src", "manifest.mjs"),
    ];
    const found = configCandidates.find((p) => existsSync(p));
    if (found) {
      manifestOverride = await evaluateCrxjsManifestConfig(found);
      baseRootOverride = dirname(found);
      if (manifestOverride) {
        extraActions.push({
          kind: "transform",
          from: found,
          to: join(absRoot, "extkit.config.ts"),
          description: `Evaluate CRXJS manifest from ${relative(absRoot, found).replaceAll("\\", "/")}`,
        });
      }
    } else {
      const variant = findCrxjsJsonManifest(absRoot);
      if (variant) {
        try {
          manifestOverride = JSON.parse(await readFile(variant.path, "utf8")) as ManifestJson;
          baseRootOverride = variant.rootDir;
          extraActions.push({
            kind: "transform",
            from: variant.path,
            to: join(absRoot, "extkit.config.ts"),
            description: `Load CRXJS manifest from ${relative(absRoot, variant.path).replaceAll("\\", "/")}`,
          });
        } catch {
          // Leave undefined so the caller emits its standard warning.
        }
      }
    }
  }

  await rewriteToolScripts(absRoot, dryRun, "vite", extraActions);

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    manifestOverride,
    baseRootOverride,
  });
  return {
    ...res,
    actions: [...extraActions, ...res.actions],
  };
}

/**
 * Migrates a `vite-plugin-web-extension` project into `entrypoints/` + `extkit.config.ts`.
 */
export async function migrateViteWebExtProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const extraActions: ExtensionJsMigrationAction[] = [];
  const warnings: string[] = [];
  await rewriteToolScripts(absRoot, dryRun, "vite", extraActions);

  const viteConfigFile = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"]
    .map((f) => join(absRoot, f))
    .find((f) => existsSync(f));
  const viteConfig = viteConfigFile ? readFileSync(viteConfigFile, "utf8") : "";

  // `root: "src"` makes Vite serve src/ (including src/public) as the site; ExtKitJS serves the project's public/.
  const viteRoot = /\broot\s*:\s*["']([^"']+)["']/.exec(viteConfig)?.[1];
  const viteRootDir = viteRoot ? resolve(absRoot, viteRoot) : undefined;
  if (viteRootDir && viteRootDir !== absRoot && existsSync(join(viteRootDir, "public"))) {
    const from = join(viteRootDir, "public");
    const to = join(absRoot, "public");
    extraActions.push({
      kind: "copy",
      from,
      to,
      description: `Copy ${relative(absRoot, from).replaceAll("\\", "/")} -> public (Vite root is ${viteRoot})`,
    });
    if (!dryRun) {
      await mkdir(to, { recursive: true });
      await cp(from, to, { recursive: true, force: false, errorOnExist: false });
    }
  }

  // Plugin options that have no automatic equivalent.
  for (const [option, advice] of [
    ["additionalInputs", "list those pages and scripts as unlisted entrypoints under entrypoints/"],
    ["webExtConfig", "use `extkit dev` options and the browser flags instead"],
    ["htmlViteConfig", "port its plugins to extkit.config.ts or run with `bundler: \"vite\"`"],
    ["scriptViteConfig", "port its plugins to extkit.config.ts or run with `bundler: \"vite\"`"],
  ] as const) {
    if (new RegExp(`\\b${option}\\b`).test(viteConfig)) {
      warnings.push(`vite.config uses the plugin option "${option}", which is not migrated; ${advice}.`);
    }
  }

  const res = await migrateExtensionJsProject(absRoot, { ...options, manifestDefaultsFromPackage: true });
  return {
    ...res,
    actions: [...extraActions, ...res.actions],
    warnings: [...res.warnings, ...warnings],
  };
}

/**
 * Bundles and evaluates one Bedframe TypeScript module (manifest or config). `@bedframe/core` is replaced by identity
 * helpers, so the project does not need Bedframe installed, and nothing but the module's own imports runs.
 */
async function evaluateBedframeModule(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const built = await Bun.build({
      entrypoints: [file],
      target: "bun",
      format: "cjs",
      plugins: [
        {
          name: "extkit-bedframe-shim",
          setup(builder) {
            builder.onResolve({ filter: /^@bedframe\/core$/ }, () => ({
              path: "@bedframe/core",
              namespace: "bedframe-shim",
            }));
            builder.onLoad({ filter: /.*/, namespace: "bedframe-shim" }, () => ({
              contents: `export const createBedframe = (cfg) => cfg;
export const createManifest = (m) => m;
export const getManifest = (m) => m;
export const bedframe = () => ({ name: "bedframe" });
`,
              loader: "js",
            }));
          },
        },
      ],
    });
    const out = built.outputs[0];
    if (!built.success || !out) return undefined;
    const mod = evaluateCjsBundle(await out.text(), file, createRequire(file));
    return mod && typeof mod === "object" ? (mod as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const BEDFRAME_BROWSERS = ["chrome", "edge", "brave", "opera", "firefox", "safari"] as const;
/** Keys ExtKitJS derives per browser itself, so a Bedframe per-browser difference in them needs no manual port. */
const BEDFRAME_DERIVED_KEYS = new Set(["background", "options_ui"]);

const isManifestObject = (v: unknown): v is ManifestJson =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v) && typeof (v as ManifestJson).name === "string";

function collectHtmlRefs(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (/\.html?$/i.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => collectHtmlRefs(v, out));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((v) => collectHtmlRefs(v, out));
  }
}

/** Recursively lists source files under `dir` that may mention page paths. */
function listSourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readDirSorted(dir)) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(abs, out);
    else if (/\.(tsx?|jsx?|mjs|vue|svelte|html)$/.test(entry.name)) out.push(abs);
  }
  return out;
}

const FONT_WEIGHTS: Array<[RegExp, number]> = [
  [/thin|hairline/, 100],
  [/extra-?light|ultra-?light/, 200],
  [/light/, 300],
  [/regular|normal|book/, 400],
  [/medium/, 500],
  [/semi-?bold|demi-?bold/, 600],
  [/extra-?bold|ultra-?bold|heavy/, 800],
  [/bold/, 700],
  [/black/, 900],
];
const FONT_FORMATS: Record<string, string> = { ttf: "truetype", otf: "opentype", woff: "woff", woff2: "woff2" };

/**
 * `@font-face` rules for the font files under `fontsDir` (`<family>/<Family>-<Weight>.ttf`), or undefined when there are
 * none. The family is the folder name (or the file prefix for files directly in `fontsDir`), the weight and italic
 * flag come from the file name.
 */
function buildFontFaceCss(fontsDir: string): string | undefined {
  if (!existsSync(fontsDir)) return undefined;
  const faces: string[] = [];
  const titleCase = (name: string) =>
    name.split(/[-_ ]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
  const visit = (dir: string, family?: string) => {
    for (const entry of readDirSorted(dir)) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(abs, family ?? titleCase(entry.name));
        continue;
      }
      const ext = entry.name.split(".").pop()!.toLowerCase();
      const format = FONT_FORMATS[ext];
      if (!format) continue;
      const stem = entry.name.slice(0, -(ext.length + 1));
      const [prefix, ...rest] = stem.split("-");
      const style = rest.join("-").toLowerCase();
      const italic = /italic|oblique/.test(style);
      const weight = FONT_WEIGHTS.find(([re]) => re.test(style.replace(/italic|oblique/g, "")))?.[1] ?? 400;
      const url = relative(fontsDir, abs).replaceAll("\\", "/");
      faces.push(
        `@font-face {\n  font-family: "${family ?? titleCase(prefix!)}";\n  src: url("./${url}") format("${format}");\n` +
          `  font-weight: ${weight};\n  font-style: ${italic ? "italic" : "normal"};\n  font-display: auto;\n}\n`,
      );
    }
  };
  visit(fontsDir);
  if (faces.length === 0) return undefined;
  return `/* Generated by \`extkit migrate\`: stands in for the unplugin-fonts "unfonts.css" virtual module. */\n${faces.join("\n")}`;
}

/**
 * Migrates a Bedframe (`@bedframe/core`) project into `entrypoints/` + `extkit.config.ts` and updates `bedframe`
 * scripts in `package.json`. Bedframe keeps its manifest in TypeScript (`src/manifests/*.ts`, one per browser, built
 * from `base.manifest.ts`), with paths relative to `src/`; the Chrome manifest becomes the shared config, and
 * differences in the other browsers' manifests are reported rather than guessed.
 */
export async function migrateBedframeProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const extraActions: ExtensionJsMigrationAction[] = [];
  const warnings: string[] = [];
  const srcDir = existsSync(join(absRoot, "src")) ? join(absRoot, "src") : absRoot;

  const manifestsDir = join(srcDir, "manifests");
  const byBrowser = new Map<string, ManifestJson>();
  let manifestFile: string | undefined;
  for (const browser of BEDFRAME_BROWSERS) {
    const file = [join(manifestsDir, `${browser}.ts`), join(manifestsDir, `${browser}.js`)].find((f) => existsSync(f));
    if (!file) continue;
    const mod = await evaluateBedframeModule(file);
    const value = mod?.[browser] ?? Object.values(mod ?? {}).find(isManifestObject);
    if (isManifestObject(value)) {
      byBrowser.set(browser, value);
      if (browser === "chrome") manifestFile = file;
    }
  }

  const configFile = [
    join(srcDir, "_config", "bedframe.config.ts"),
    join(srcDir, "_config", "bedframe.config.js"),
    join(absRoot, "bedframe.config.ts"),
    join(absRoot, "bedframe.config.js"),
  ].find((f) => existsSync(f));
  const config = configFile ? await evaluateBedframeModule(configFile) : undefined;
  const configDefault = (config?.["default"] ?? config) as
    | { extension?: { manifest?: unknown[]; pages?: Record<string, string> } }
    | undefined;

  let manifestOverride: ManifestJson | undefined = byBrowser.get("chrome") ?? [...byBrowser.values()][0];
  if (!manifestOverride) {
    // No per-browser manifest files: fall back to whatever the config lists.
    manifestOverride = configDefault?.extension?.manifest?.find(isManifestObject);
  }
  if (manifestOverride) {
    const from = manifestFile ?? configFile ?? absRoot;
    extraActions.push({
      kind: "transform",
      from,
      to: join(absRoot, "extkit.config.ts"),
      description: `Evaluate Bedframe manifest from ${relative(absRoot, from).replaceAll("\\", "/")}`,
    });
  } else {
    warnings.push(
      "Could not read a Bedframe manifest (expected src/manifests/chrome.ts or a manifest listed in " +
        "src/_config/bedframe.config.ts); nothing was migrated from it.",
    );
  }

  // Per-browser differences ExtKitJS cannot infer.
  const primary = byBrowser.get("chrome");
  if (primary) {
    for (const [browser, manifest] of byBrowser) {
      if (browser === "chrome") continue;
      const differing = Object.keys({ ...primary, ...manifest }).filter(
        (key) => JSON.stringify(primary[key]) !== JSON.stringify(manifest[key]) && !BEDFRAME_DERIVED_KEYS.has(key),
      );
      if (differing.length > 0) {
        warnings.push(
          `Bedframe's ${browser} manifest differs from chrome in: ${differing.join(", ")}. ExtKitJS builds every browser ` +
            `from one config; port these with \`manifest: ({ browser }) => ...\` in extkit.config.ts if they matter.`,
        );
      }
    }
  }

  await rewriteToolScripts(absRoot, dryRun, "bedframe", extraActions);

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    manifestOverride,
    baseRootOverride: srcDir,
  });
  const actions = [...extraActions, ...res.actions];
  warnings.push(...res.warnings.filter((w) => !/^No manifest\.json found/.test(w)));

  // Pages listed in the Bedframe config but not named by the manifest (an overlay's iframe page, a welcome page, ...)
  // would be dropped; keep them as unlisted pages.
  const referenced = new Set<string>();
  collectHtmlRefs(manifestOverride, referenced);
  const referencedAbs = new Set([...referenced].map((r) => resolve(srcDir, r)));
  const pages = configDefault?.extension?.pages ?? {};
  const outEntryDir = join(absRoot, "entrypoints");
  const movedPages = new Map<string, string>();
  for (const [name, rel] of Object.entries(pages)) {
    const src = resolve(absRoot, rel);
    if (typeof rel !== "string" || referencedAbs.has(src) || !existsSync(src)) continue;
    const dest = join(outEntryDir, `${name}.html`);
    if (existsSync(dest)) continue;
    actions.push({
      kind: "copy",
      from: src,
      to: dest,
      description: `Migrate unlisted page "${name}" -> entrypoints/${name}.html`,
    });
    movedPages.set(relative(srcDir, src).replaceAll("\\", "/"), `${name}.html`);
    if (!dryRun) {
      await mkdir(outEntryDir, { recursive: true });
      await writeFile(dest, rewriteRelativeRefs(await readFile(src, "utf8"), dirname(src), dirname(dest), true), "utf8");
    }
  }
  for (const action of actions) {
    if (action.kind === "copy" && action.from && /\.html?$/i.test(action.to)) {
      movedPages.set(relative(srcDir, action.from).replaceAll("\\", "/"), basename(action.to));
    }
  }

  // Code that builds a page URL by hand (`chrome.runtime.getURL('pages/main.html')`) now points at a path that
  // no longer exists, because pages are emitted by entrypoint name.
  // The manifest and config files describe the old layout and are not carried over, so they are not checked.
  const isBedframeConfigFile = (file: string) =>
    resolve(file).startsWith(manifestsDir) || resolve(file).startsWith(join(srcDir, "_config"));
  for (const file of listSourceFiles(srcDir).filter((f) => !isBedframeConfigFile(f))) {
    const text = readFileSync(file, "utf8");
    for (const [oldRel, newName] of movedPages) {
      if (text.includes(`'${oldRel}'`) || text.includes(`"${oldRel}"`) || text.includes(`\`${oldRel}\``)) {
        warnings.push(
          `${relative(absRoot, file).replaceAll("\\", "/")} refers to "${oldRel}", which is now built as "${newName}"; update the URL.`,
        );
      }
    }
  }

  // `unfonts.css` is a virtual module from unplugin-fonts that only exists under Vite: replace it with a real file.
  const fontFiles = listSourceFiles(srcDir).filter((f) => /['"]unfonts\.css['"]/.test(readFileSync(f, "utf8")));
  if (fontFiles.length > 0) {
    const fontsDir = join(srcDir, "assets", "fonts");
    const css = buildFontFaceCss(fontsDir);
    const cssPath = join(fontsDir, "unfonts.css");
    if (css) {
      actions.push({
        kind: "create",
        to: cssPath,
        description: `Generate ${relative(absRoot, cssPath).replaceAll("\\", "/")} (@font-face rules for the fonts in assets/fonts)`,
      });
      if (!dryRun && !existsSync(cssPath)) await writeFile(cssPath, css, "utf8");
    }
    for (const file of fontFiles) {
      const original = readFileSync(file, "utf8");
      const target = css
        ? (() => {
            const rel = relative(dirname(file), cssPath).replaceAll("\\", "/");
            return rel.startsWith(".") ? rel : `./${rel}`;
          })()
        : undefined;
      const next = original.replace(
        /^([ \t]*)import\s+(["'])unfonts\.css\2(;?)[ \t]*(?:\r?\n)?/gm,
        (_all, indent: string, quote: string, semi: string) =>
          target ? `${indent}import ${quote}${target}${quote}${semi}\n` : "",
      );
      actions.push({
        kind: "transform",
        from: file,
        to: file,
        description: target
          ? `Point the "unfonts.css" import at ${relative(absRoot, cssPath).replaceAll("\\", "/")}`
          : `Remove the "unfonts.css" import (no fonts found)`,
      });
      if (!dryRun) await writeFile(file, next, "utf8");
    }
    warnings.push(
      css
        ? `"unfonts.css" came from an unplugin-fonts setup that is not part of the project, so @font-face rules were ` +
            `generated from ${relative(absRoot, fontsDir).replaceAll("\\", "/")} (family names from folder names, weights ` +
            `from file names) and ${fontFiles.length} import(s) now point at them. Check the families.`
        : `${fontFiles.length} file(s) imported "unfonts.css" (an unplugin-fonts virtual module) but no fonts were found ` +
            `in ${relative(absRoot, fontsDir).replaceAll("\\", "/")}; the imports were removed.`,
    );
  }

  return { ...res, actions, warnings };
}
