import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { buildExtension } from "../build";
import { loadConfig, type LoadConfigOverrides } from "../config";
import { packageOf } from "../build/size";
import { explainManifestPermissions } from "../build/manifest";
import type { BrowserTarget, BuildPluginPassReport, EntrypointKind, ManifestVersion } from "../types";

export interface ParityDiffItem {
  index?: number;
  field: string;
  expected: unknown;
  actual: unknown;
}

export interface ParitySizeCategory {
  expectedBytes: number;
  actualBytes: number;
  deltaBytes: number;
}

export interface BuildParityReport {
  expectedDir: string;
  actualDir: string;
  compatible: boolean;
  runtimeCompatible: boolean;
  permissions: { added: string[]; removed: string[] };
  permissionReasons: Record<string, string[]>;
  hostPermissions: { added: string[]; removed: string[] };
  background: { expected: unknown; actual: unknown; match: boolean; bundlerExpectedDiff?: boolean; note?: string };
  pages: Record<string, { expected?: string | undefined; actual?: string | undefined; match: boolean }>;
  contentScripts: {
    expectedCount: number;
    actualCount: number;
    scopeDiffs: ParityDiffItem[];
  };
  webAccessibleResources: {
    expectedCount: number;
    actualCount: number;
    missingResources: string[];
    scopeDiffs: ParityDiffItem[];
  };
  missingReferencedFiles: string[];
  files: {
    onlyInExpected: string[];
    onlyInActual: string[];
    /** Files present on both sides under another path or hash (WXT "popup.html" and "assets/popup-AbC123.css" against "popup/index.html" and "chunks/index-xyz789.css"). */
    movedFiles: Array<{ expected: string; actual: string }>;
    sharedCount: number;
  };
  /** The files that account for most of the size difference, biggest first: a file on both sides, a moved or re-hashed pair, or a file on one side only. */
  sizeDiffs: Array<{ file: string; expectedBytes: number; actualBytes: number; deltaBytes: number }>;
  sizeBreakdown: {
    total: ParitySizeCategory;
    js: ParitySizeCategory;
    css: ParitySizeCategory;
    locales: ParitySizeCategory;
    assets: ParitySizeCategory;
  };
  summary: string[];
}

async function listDirFiles(dir: string): Promise<Set<string>> {
  const out = new Set<string>();
  const glob = new Bun.Glob("**/*");
  for await (const rel of glob.scan({ cwd: dir, onlyFiles: true })) {
    out.add(rel.replaceAll("\\", "/"));
  }
  return out;
}

/** A content script entry as written in a built manifest; every field is compared as JSON, never trusted. */
interface ManifestContentScript {
  js?: unknown;
  [field: string]: unknown;
}

/** The manifest members the parity checks read. Everything else is carried as `unknown`. */
interface ParityManifest {
  action?: { default_popup?: string };
  browser_action?: { default_popup?: string };
  options_ui?: { page?: string };
  options_page?: string;
  side_panel?: { default_path?: string };
  sidebar_action?: { default_panel?: string };
  chrome_url_overrides?: { newtab?: string };
  devtools_page?: string;
  sandbox?: { pages?: string[] };
  background?: { service_worker?: string; page?: string; scripts?: unknown[] } | null;
  web_accessible_resources?: unknown[];
  [key: string]: unknown;
}

function extractPages(m: ParityManifest): Record<string, string | undefined> {
  return {
    popup: m.action?.default_popup ?? m.browser_action?.default_popup,
    options: m.options_ui?.page ?? m.options_page,
    sidepanel: m.side_panel?.default_path ?? m.sidebar_action?.default_panel,
    newtab: m.chrome_url_overrides?.newtab,
    devtools: m.devtools_page,
    sandbox: Array.isArray(m.sandbox?.pages) ? m.sandbox.pages[0] : undefined,
  };
}

function extractWarResources(m: ParityManifest): string[] {
  if (!Array.isArray(m.web_accessible_resources)) return [];
  const res = new Set<string>();
  for (const item of m.web_accessible_resources) {
    if (typeof item === "string") res.add(item);
    else if (item && Array.isArray((item as { resources?: unknown }).resources)) {
      for (const r of (item as { resources: unknown[] }).resources) if (typeof r === "string") res.add(r);
    }
  }
  return [...res].sort();
}

/**
 * Compares two built extension output directories (e.g. WXT vs Extkit) and reports
 * differences in permissions, content-script scope, background, pages, WAR, and files.
 */
export async function compareBuildOutputs(
  expectedDir: string,
  actualDir: string,
): Promise<BuildParityReport> {
  const absExpected = resolve(expectedDir);
  const absActual = resolve(actualDir);
  const expManifestPath = join(absExpected, "manifest.json");
  const actManifestPath = join(absActual, "manifest.json");
  if (!existsSync(expManifestPath)) {
    throw new Error(`Missing manifest.json in expected directory: ${absExpected}`);
  }
  if (!existsSync(actManifestPath)) {
    throw new Error(`Missing manifest.json in actual directory: ${absActual}`);
  }

  const expM = (await Bun.file(expManifestPath).json()) as ParityManifest;
  const actM = (await Bun.file(actManifestPath).json()) as ParityManifest;

  // Optional permissions are listed with the others, marked, so asking for one at install time instead of on demand shows up.
  const permList = (m: ParityManifest, key: string, mark: string): string[] =>
    (Array.isArray(m[key]) ? (m[key] as unknown[]) : []).filter((p): p is string => typeof p === "string").map((p) => `${mark}${p}`);
  const expPerms = new Set<string>([...permList(expM, "permissions", ""), ...permList(expM, "optional_permissions", "(optional) ")]);
  const actPerms = new Set<string>([...permList(actM, "permissions", ""), ...permList(actM, "optional_permissions", "(optional) ")]);
  const permissions = {
    added: [...actPerms].filter((p) => !expPerms.has(p)).sort(),
    removed: [...expPerms].filter((p) => !actPerms.has(p)).sort(),
  };
  const permissionReasons = explainManifestPermissions(actM, {
    hasSidepanel: Boolean(actM.side_panel || actM.sidebar_action),
    hasDnr: Boolean(actM.declarative_net_request),
  });

  const expHosts = new Set<string>([...permList(expM, "host_permissions", ""), ...permList(expM, "optional_host_permissions", "(optional) ")]);
  const actHosts = new Set<string>([...permList(actM, "host_permissions", ""), ...permList(actM, "optional_host_permissions", "(optional) ")]);
  const hostPermissions = {
    added: [...actHosts].filter((h) => !expHosts.has(h)).sort(),
    removed: [...expHosts].filter((h) => !actHosts.has(h)).sort(),
  };

  const expBg = expM.background ?? null;
  const actBg = actM.background ?? null;
  const bgMatch = JSON.stringify(expBg) === JSON.stringify(actBg);

  const expPages = extractPages(expM);
  const actPages = extractPages(actM);
  const pages: BuildParityReport["pages"] = {};
  for (const key of new Set([...Object.keys(expPages), ...Object.keys(actPages)])) {
    const eVal = expPages[key];
    const aVal = actPages[key];
    if (eVal !== undefined || aVal !== undefined) {
      pages[key] = { expected: eVal, actual: aVal, match: Boolean(eVal) === Boolean(aVal) };
    }
  }

  // Tools list the same scripts in different orders, and the same matches in different orders. Neither changes what
  // runs, so both sides are put in one order (by matches, then world) before they are compared.
  const sortedList = (v: unknown): unknown => (Array.isArray(v) ? [...v].map(String).sort() : v);
  const orderCs = (list: unknown): ManifestContentScript[] => {
    const scripts = Array.isArray(list) ? (list as ManifestContentScript[]) : [];
    const key = (s: ManifestContentScript) =>
      JSON.stringify([sortedList(s.matches), s.world ?? "ISOLATED", s.run_at ?? "document_idle", s.all_frames ?? false, sortedList(s.exclude_matches)]);
    return [...scripts].sort((a, b) => key(a).localeCompare(key(b)));
  };
  const expCs = orderCs(expM.content_scripts);
  const actCs = orderCs(actM.content_scripts);
  const scopeDiffs: ParityDiffItem[] = [];
  const maxCs = Math.max(expCs.length, actCs.length);
  for (let i = 0; i < maxCs; i++) {
    const e = expCs[i];
    const a = actCs[i];
    if (!e || !a) {
      scopeDiffs.push({ index: i, field: "entry", expected: e ?? null, actual: a ?? null });
      continue;
    }
    // A value spelled out as its default is the same as leaving it out.
    const defaults: Record<string, unknown> = { run_at: "document_idle", world: "ISOLATED", all_frames: false, match_about_blank: false, match_origin_as_fallback: false };
    for (const field of ["matches", "exclude_matches", "include_globs", "exclude_globs", "run_at", "world", "all_frames", "match_about_blank", "match_origin_as_fallback"]) {
      const same = (v: unknown) => JSON.stringify(sortedList(v ?? defaults[field]) ?? null);
      if (same(e[field]) !== same(a[field])) {
        scopeDiffs.push({ index: i, field, expected: e[field], actual: a[field] });
      }
    }
  }

  const expWar = extractWarResources(expM);
  const actWar = new Set(extractWarResources(actM));
  const missingResources = expWar.filter((r) => !actWar.has(r));

  const warScopeMap = (m: ParityManifest) => {
    const map = new Map<string, string[]>();
    if (!Array.isArray(m.web_accessible_resources)) return map;
    for (const item of m.web_accessible_resources) {
      const entry = item as { resources?: unknown; matches?: unknown | undefined } | null;
      if (entry && typeof entry === "object" && Array.isArray(entry.resources)) {
        const matches = Array.isArray(entry.matches) ? [...entry.matches].sort() : [];
        for (const r of entry.resources) {
          if (typeof r === "string") map.set(r, matches);
        }
      }
    }
    return map;
  };
  const expWarScopes = warScopeMap(expM);
  const actWarScopes = warScopeMap(actM);
  const warScopeDiffs: ParityDiffItem[] = [];
  for (const [res, expMatches] of expWarScopes.entries()) {
    const actMatches = actWarScopes.get(res);
    if (actMatches && JSON.stringify(expMatches) !== JSON.stringify(actMatches)) {
      warScopeDiffs.push({ field: `web_accessible_resources:${res}`, expected: expMatches, actual: actMatches });
    }
  }
  for (const [res, actMatches] of actWarScopes.entries()) {
    if (!expWarScopes.has(res)) {
      warScopeDiffs.push({ field: `web_accessible_resources:${res}`, expected: null, actual: actMatches });
    }
  }

  const expFiles = await listDirFiles(absExpected);
  const actFiles = await listDirFiles(absActual);
  const { onlyInExpected, onlyInActual, movedFiles } = pairMovedFiles(
    [...expFiles].filter((f) => !actFiles.has(f)).sort(),
    [...actFiles].filter((f) => !expFiles.has(f)).sort(),
  );
  const sharedCount = [...expFiles].filter((f) => actFiles.has(f)).length;

  const referencedFiles = new Set<string>();
  const addRef = (p: unknown) => {
    if (typeof p === "string" && p.trim() && !p.includes("*")) {
      referencedFiles.add(p.replace(/^\/+/, "").replaceAll("\\", "/"));
    }
  };
  if (actBg) {
    addRef(actBg.service_worker);
    addRef(actBg.page);
    if (Array.isArray(actBg.scripts)) actBg.scripts.forEach(addRef);
  }
  for (const p of Object.values(actPages)) addRef(p);
  for (const cs of actCs) {
    if (Array.isArray(cs?.js)) cs.js.forEach(addRef);
    if (Array.isArray(cs?.css)) cs.css.forEach(addRef);
  }
  for (const r of actWar) addRef(r);
  if (actM.icons && typeof actM.icons === "object") {
    for (const ic of Object.values(actM.icons)) addRef(ic);
  }
  const missingReferencedFiles = [...referencedFiles].filter((f) => !actFiles.has(f)).sort();

async function computeSizeBuckets(dir: string, files: Set<string>) {
  let js = 0;
  let css = 0;
  let locales = 0;
  let assets = 0;
  let total = 0;
  for (const rel of files) {
    const size = Bun.file(join(dir, rel)).size;
    total += size;
    if (rel.startsWith("_locales/")) {
      locales += size;
    } else if (rel.endsWith(".js") || rel.endsWith(".mjs")) {
      js += size;
    } else if (rel.endsWith(".css")) {
      css += size;
    } else {
      assets += size;
    }
  }
  return { total, js, css, locales, assets };
}

  const pageMissing = Object.values(pages).some((p) => !p.match);
  const expBgObj = (expBg && typeof expBg === "object" ? expBg : {}) as Record<string, unknown>;
  const actBgObj = (actBg && typeof actBg === "object" ? actBg : {}) as Record<string, unknown>;
  const bgBundlerExpectedDiff =
    !bgMatch &&
    typeof expBgObj.service_worker === "string" &&
    expBgObj.service_worker === actBgObj.service_worker &&
    (actBgObj.type === "module" || expBgObj.type === "module");
  const bgNote = bgBundlerExpectedDiff
    ? 'Expected ESM bundler difference: `"type": "module"` enables native ES module service worker loading in Chromium MV3 (runtime-equivalent).'
    : undefined;

  const coreCompatible =
    permissions.added.length === 0 &&
    permissions.removed.length === 0 &&
    hostPermissions.added.length === 0 &&
    hostPermissions.removed.length === 0 &&
    scopeDiffs.length === 0 &&
    warScopeDiffs.length === 0 &&
    missingResources.length === 0 &&
    missingReferencedFiles.length === 0 &&
    !pageMissing;
  const compatible = coreCompatible && bgMatch;
  const runtimeCompatible = coreCompatible && (bgMatch || bgBundlerExpectedDiff);

  const expSizes = await computeSizeBuckets(absExpected, expFiles);
  const actSizes = await computeSizeBuckets(absActual, actFiles);
  const mkCat = (e: number, a: number): ParitySizeCategory => ({
    expectedBytes: e,
    actualBytes: a,
    deltaBytes: a - e,
  });
  const sizeBreakdown = {
    total: mkCat(expSizes.total, actSizes.total),
    js: mkCat(expSizes.js, actSizes.js),
    css: mkCat(expSizes.css, actSizes.css),
    locales: mkCat(expSizes.locales, actSizes.locales),
    assets: mkCat(expSizes.assets, actSizes.assets),
  };

  const sizeOf = (dir: string, rel: string) => Bun.file(join(dir, rel)).size;
  const diffRows: BuildParityReport["sizeDiffs"] = [];
  const pushRow = (file: string, e: number, a: number) => {
    if (e !== a) diffRows.push({ file, expectedBytes: e, actualBytes: a, deltaBytes: a - e });
  };
  for (const f of expFiles) if (actFiles.has(f)) pushRow(f, sizeOf(absExpected, f), sizeOf(absActual, f));
  for (const m of movedFiles) pushRow(m.expected === m.actual ? m.actual : `${m.expected} -> ${m.actual}`, sizeOf(absExpected, m.expected), sizeOf(absActual, m.actual));
  for (const f of onlyInExpected) pushRow(f, sizeOf(absExpected, f), 0);
  for (const f of onlyInActual) pushRow(f, 0, sizeOf(absActual, f));
  const sizeDiffs = diffRows.sort((x, y) => Math.abs(y.deltaBytes) - Math.abs(x.deltaBytes)).slice(0, 8);

  const summary: string[] = [];
  summary.push(
    `Parity: ${compatible ? "COMPATIBLE" : runtimeCompatible ? "RUNTIME COMPATIBLE (expected bundler diffs)" : "DIFFS DETECTED"}`,
  );
  if (permissions.added.length || permissions.removed.length) {
    summary.push(`Permissions: +[${permissions.added.join(", ")}] -[${permissions.removed.join(", ")}]`);
  }
  if (hostPermissions.added.length || hostPermissions.removed.length) {
    summary.push(`Host permissions: +[${hostPermissions.added.join(", ")}] -[${hostPermissions.removed.join(", ")}]`);
  }
  if (!bgMatch) {
    summary.push(
      `Background differs (expected=${JSON.stringify(expBg)}, actual=${JSON.stringify(actBg)})${bgNote ? ` - ${bgNote}` : ""}`,
    );
  }
  if (scopeDiffs.length > 0) summary.push(`Content script scope diffs: ${scopeDiffs.length}`);
  if (missingResources.length > 0) summary.push(`Missing WAR resources: ${missingResources.join(", ")}`);
  if (warScopeDiffs.length > 0) summary.push(`WAR scope diffs: ${warScopeDiffs.length}`);
  if (missingReferencedFiles.length > 0) {
    summary.push(`Missing referenced files: ${missingReferencedFiles.join(", ")}`);
  }
  const fmtDelta = (n: number) => `${n >= 0 ? "+" : ""}${(n / 1024).toFixed(1)} KiB`;
  summary.push(
    `Size delta: total ${fmtDelta(sizeBreakdown.total.deltaBytes)} (js ${fmtDelta(sizeBreakdown.js.deltaBytes)}, css ${fmtDelta(sizeBreakdown.css.deltaBytes)}, locales ${fmtDelta(sizeBreakdown.locales.deltaBytes)})`,
  );

  return {
    expectedDir: absExpected,
    actualDir: absActual,
    compatible,
    runtimeCompatible,
    permissions,
    permissionReasons,
    hostPermissions,
    background: {
      expected: expBg,
      actual: actBg,
      match: bgMatch,
      ...(bgBundlerExpectedDiff ? { bundlerExpectedDiff: true } : {}),
      ...(bgNote ? { note: bgNote } : {}),
    },
    pages,
    contentScripts: { expectedCount: expCs.length, actualCount: actCs.length, scopeDiffs },
    webAccessibleResources: {
      expectedCount: expWar.length,
      actualCount: actWar.size,
      missingResources,
      scopeDiffs: warScopeDiffs,
    },
    missingReferencedFiles,
    files: { onlyInExpected, onlyInActual, movedFiles, sharedCount },
    sizeDiffs,
    sizeBreakdown,
    summary,
  };
}

export interface EntrypointInspectResult {
  name: string;
  kind: EntrypointKind;
  sourceFile: string;
  browser: BrowserTarget;
  manifestVersion: ManifestVersion;
  format: "esm" | "iife" | "html" | "data";
  emittedFiles: string[];
  manifestSection: unknown;
  plugins: BuildPluginPassReport[];
}

/**
 * Inspects a single entrypoint by name, kind, or relative path: builds the project,
 * then reports its source file, target, format, emitted outputs, manifest section, and plugins.
 */
export async function inspectEntrypoint(
  rootDir = process.cwd(),
  query: string,
  options: { browser?: BrowserTarget | undefined; manifestVersion?: ManifestVersion | undefined } = {},
): Promise<EntrypointInspectResult> {
  const cfg = await loadConfig(rootDir, options);
  const res = await buildExtension(rootDir, options);
  const q = query.trim().replaceAll("\\", "/");
  const ep = res.entrypoints.find(
    (e) =>
      e.name === q ||
      e.kind === q ||
      `${e.kind}:${e.name}` === q ||
      relative(cfg.entrypointsDir, e.inputPath).replaceAll("\\", "/").includes(q),
  );
  if (!ep) {
    const avail = res.entrypoints.map((e) => `${e.kind}:${e.name}`).join(", ");
    throw new Error(`Entrypoint "${query}" not found. Available: ${avail || "none"}`);
  }

  const manifest = (await Bun.file(res.manifestPath).json()) as ParityManifest;
  const relOutputs = res.outputs.map((p) => relative(res.outDir, p).replaceAll("\\", "/"));

  let format: EntrypointInspectResult["format"];
  let emittedFiles: string[];
  let manifestSection: unknown = null;

  if (ep.kind === "background") {
    format = cfg.manifestVersion === 2 ? "iife" : "esm";
    emittedFiles = relOutputs.filter((f) => f === "background.js" || f.startsWith("background/"));
    manifestSection = manifest.background ?? null;
  } else if (ep.kind === "content") {
    format = ep.format === "esm" ? "esm" : "iife";
    emittedFiles = relOutputs.filter(
      (f) => f.startsWith(`content-scripts/${ep.name}.`) || f.startsWith(`content-scripts/${ep.name}-`) || f.startsWith(`content-scripts/chunks/${ep.name}.`),
    );
    const csList = Array.isArray(manifest.content_scripts) ? (manifest.content_scripts as ManifestContentScript[]) : [];
    manifestSection = csList.find((cs) =>
      Array.isArray(cs?.js) && cs.js.some((j: string) => j.includes(`/${ep.name}.js`) || j === `${ep.name}.js`),
    ) ?? null;
  } else if (ep.kind === "dnr") {
    format = "data";
    emittedFiles = relOutputs.filter((f) => f.includes(ep.name) && f.endsWith(".json"));
    manifestSection = manifest.declarative_net_request ?? null;
  } else {
    format = ep.isHtml ? "html" : "esm";
    emittedFiles = relOutputs.filter(
      (f) => f === `${ep.name}.html` || f === `${ep.name}/index.html` || f === `${ep.name}.js`,
    );
    if (ep.kind === "popup") manifestSection = manifest.action ?? manifest.browser_action ?? null;
    else if (ep.kind === "options") manifestSection = manifest.options_ui ?? manifest.options_page ?? null;
    else if (ep.kind === "sidepanel") manifestSection = manifest.side_panel ?? manifest.sidebar_action ?? null;
    else if (ep.kind === "newtab") manifestSection = manifest.chrome_url_overrides ?? null;
    else if (ep.kind === "devtools") manifestSection = manifest.devtools_page ?? null;
    else if (ep.kind === "sandbox") manifestSection = manifest.sandbox ?? null;
  }

  return {
    name: ep.name,
    kind: ep.kind,
    sourceFile: ep.inputPath,
    browser: res.browser,
    manifestVersion: cfg.manifestVersion,
    format,
    emittedFiles,
    manifestSection,
    plugins: res.pluginReport ?? [],
  };
}

export interface DeterministicBuildReport {
  deterministic: boolean;
  build1Count: number;
  build2Count: number;
  onlyInBuild1: string[];
  onlyInBuild2: string[];
  changedFiles: Array<{ path: string; hash1: string; hash2: string; size1: number; size2: number }>;
}

async function snapshotDirHashes(dir: string): Promise<Map<string, { sha256: string; size: number }>> {
  const out = new Map<string, { sha256: string; size: number }>();
  if (!existsSync(dir)) return out;
  const glob = new Bun.Glob("**/*");
  for await (const rel of glob.scan({ cwd: dir, onlyFiles: true })) {
    const norm = rel.replaceAll("\\", "/");
    const bytes = await Bun.file(join(dir, rel)).bytes();
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    out.set(norm, { sha256: hasher.digest("hex"), size: bytes.length });
  }
  return out;
}

/**
 * Builds an extension twice from a clean output directory and compares all
 * emitted file paths and SHA-256 hashes to detect non-deterministic outputs.
 */
export async function verifyDeterministicBuild(
  rootDir = process.cwd(),
  overrides: LoadConfigOverrides = {},
): Promise<DeterministicBuildReport> {
  const { rm } = await import("node:fs/promises");
  const { loadConfig } = await import("../config");
  const cfg = await loadConfig(rootDir, overrides);

  await rm(cfg.outDir, { recursive: true, force: true });
  await buildExtension(rootDir, overrides);
  const snap1 = await snapshotDirHashes(cfg.outDir);

  await rm(cfg.outDir, { recursive: true, force: true });
  await buildExtension(rootDir, overrides);
  const snap2 = await snapshotDirHashes(cfg.outDir);

  const onlyInBuild1 = [...snap1.keys()].filter((k) => !snap2.has(k)).sort();
  const onlyInBuild2 = [...snap2.keys()].filter((k) => !snap1.has(k)).sort();
  const changedFiles: DeterministicBuildReport["changedFiles"] = [];
  for (const [path, meta1] of snap1.entries()) {
    const meta2 = snap2.get(path);
    if (!meta2) continue;
    if (meta1.sha256 !== meta2.sha256) {
      changedFiles.push({
        path,
        hash1: meta1.sha256,
        hash2: meta2.sha256,
        size1: meta1.size,
        size2: meta2.size,
      });
    }
  }
  changedFiles.sort((a, b) => a.path.localeCompare(b.path));

  return {
    deterministic: onlyInBuild1.length === 0 && onlyInBuild2.length === 0 && changedFiles.length === 0,
    build1Count: snap1.size,
    build2Count: snap2.size,
    onlyInBuild1,
    onlyInBuild2,
    changedFiles,
  };
}

/** "assets/popup-CLEPphX6.css" -> "popup.css"; "popup/index.html" -> "popup.html": a name without folder, hash or "index". */
function looseFileKey(path: string): string {
  const parts = path.split("/");
  const file = parts.pop() ?? path;
  const dot = file.lastIndexOf(".");
  const ext = dot > 0 ? file.slice(dot) : "";
  let stem = (dot > 0 ? file.slice(0, dot) : file).replace(/[-.][A-Za-z0-9_]{8}$/, "");
  if (stem === "index" && parts.length > 0) stem = parts[parts.length - 1]!;
  return `${stem}${ext}`;
}

/**
 * Files that exist on one side only often are the same file under a name a bundler chose differently. Two files pair
 * up when their names agree once the folder, the content hash and a trailing "index" are ignored; of the rest, a lone
 * file of an extension on each side pairs too. What does not pair stays listed as missing.
 */
export function pairMovedFiles(
  onlyExpected: string[],
  onlyActual: string[],
): { onlyInExpected: string[]; onlyInActual: string[]; movedFiles: Array<{ expected: string; actual: string }> } {
  const moved: Array<{ expected: string; actual: string }> = [];
  const exp = new Set(onlyExpected);
  const act = new Set(onlyActual);
  const take = (e: string, a: string) => {
    moved.push({ expected: e, actual: a });
    exp.delete(e);
    act.delete(a);
  };
  const group = (files: Set<string>, keyOf: (f: string) => string) => {
    const m = new Map<string, string[]>();
    for (const f of files) m.set(keyOf(f), [...(m.get(keyOf(f)) ?? []), f]);
    return m;
  };
  for (const keyOf of [looseFileKey, (f: string) => (f.lastIndexOf(".") > 0 ? f.slice(f.lastIndexOf(".")) : "")]) {
    const e = group(exp, keyOf);
    const a = group(act, keyOf);
    for (const [key, list] of e) {
      const other = a.get(key);
      if (list.length === 1 && other?.length === 1) take(list[0]!, other[0]!);
    }
  }
  return { onlyInExpected: [...exp].sort(), onlyInActual: [...act].sort(), movedFiles: moved.sort((x, y) => x.expected.localeCompare(y.expected)) };
}

export interface SizeCauseRow {
  /** A package name, or "(your code)". */
  name: string;
  expectedBytes: number;
  actualBytes: number;
  deltaBytes: number;
}

export interface SizeCauseReport {
  /** False when a side has no source maps, so sizes cannot be told apart by package. */
  available: boolean;
  rows: SizeCauseRow[];
  /** Total size of the scripts that have a source map, on each side; the rows add up to the difference of these. */
  expectedScriptBytes?: number;
  actualScriptBytes?: number;
  note: string;
}

/** Bytes per package in the output, read from the `.map` files in a build folder. */
async function packageBytesFromMaps(dir: string): Promise<{ maps: number; bytes: Map<string, number>; outputTotal: number }> {
  const bytes = new Map<string, number>();
  let maps = 0;
  let outputTotal = 0;
  if (!existsSync(dir)) return { maps, bytes, outputTotal };
  // JavaScript only: a `.css.map` is not part of what a package adds to the scripts.
  for await (const rel of new Bun.Glob("**/*.{js,mjs,cjs}.map").scan({ cwd: dir, onlyFiles: true })) {
    let map: { sources?: string[]; sourcesContent?: Array<string | null> };
    try {
      map = JSON.parse(await Bun.file(join(dir, rel)).text());
    } catch {
      continue;
    }
    if (!Array.isArray(map.sources)) continue;
    // Bytes that each source really contributes to the output file, from the map's own mappings. A tree-shaken module
    // still lists its whole file in sourcesContent, so counting that would overstate what a package costs.
    const generated = Bun.file(join(dir, rel.replace(/\.map$/, "")));
    const mappings = (map as { mappings?: string }).mappings;
    let perSource: Map<number, number> | undefined;
    if (typeof mappings === "string" && mappings && (await generated.exists())) {
      const text = await generated.text();
      perSource = outputBytesBySource(mappings, text);
      outputTotal += Buffer.byteLength(text); // bytes, like every other size here (a character can be several bytes)
    }
    if (!perSource && !Array.isArray(map.sourcesContent)) continue;
    maps++;
    map.sources.forEach((source, i) => {
      const size = perSource ? (perSource.get(i) ?? 0) : typeof map.sourcesContent?.[i] === "string" ? Buffer.byteLength(map.sourcesContent[i]!) : 0;
      if (size === 0) return;
      const name = packageOf(source.replaceAll("\\", "/")) ?? "(your code)";
      bytes.set(name, (bytes.get(name) ?? 0) + size);
    });
  }
  return { maps, bytes, outputTotal };
}

/**
 * Which packages make one build bigger than the other, from the source maps of both. The numbers are the bytes each package
 * adds to the output files (mappings), so a module that was tree-shaken away costs nothing.
 */
export async function explainSizeByPackage(expectedDir: string, actualDir: string): Promise<SizeCauseReport> {
  const [exp, act] = await Promise.all([packageBytesFromMaps(resolve(expectedDir)), packageBytesFromMaps(resolve(actualDir))]);
  if (exp.maps === 0 || act.maps === 0) {
    const missing = [exp.maps === 0 ? "expected" : "", act.maps === 0 ? "actual" : ""].filter(Boolean).join(" and ");
    return {
      available: false,
      rows: [],
      note: `No source maps in the ${missing} build, so sizes cannot be split by package. Build both with source maps (extkit: sourcemap: "linked" in extkit.config; WXT: set vite: () => ({ build: { sourcemap: true } }) in wxt.config.ts), then run this again.`,
    };
  }
  // Output no mapping points at (wrappers, generated names, helpers) is shown as its own row, so the rows add up to the
  // real difference in script size and the two builds can be compared fairly even when their maps are mapped differently.
  const attributed = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  if (exp.outputTotal > 0) exp.bytes.set("(not mapped to a source)", Math.max(0, exp.outputTotal - attributed(exp.bytes)));
  if (act.outputTotal > 0) act.bytes.set("(not mapped to a source)", Math.max(0, act.outputTotal - attributed(act.bytes)));
  const names = new Set([...exp.bytes.keys(), ...act.bytes.keys()]);
  const all = [...names]
    .map((name) => {
      const e = exp.bytes.get(name) ?? 0;
      const a = act.bytes.get(name) ?? 0;
      return { name, expectedBytes: e, actualBytes: a, deltaBytes: a - e };
    })
    .filter((r) => r.deltaBytes !== 0)
    .sort((x, y) => Math.abs(y.deltaBytes) - Math.abs(x.deltaBytes));
  const rows = all.slice(0, 12);
  // The rest is one row, so the rows always add up to the whole difference in script size.
  const rest = all.slice(12);
  if (rest.length > 0) {
    rows.push({
      name: `(${rest.length} smaller differences)`,
      expectedBytes: rest.reduce((n, r) => n + r.expectedBytes, 0),
      actualBytes: rest.reduce((n, r) => n + r.actualBytes, 0),
      deltaBytes: rest.reduce((n, r) => n + r.deltaBytes, 0),
    });
  }
  return { available: true, rows, expectedScriptBytes: exp.outputTotal, actualScriptBytes: act.outputTotal, note: "Bytes each package contributes to the output, from the source maps." };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/**
 * Characters of the generated file that each source index accounts for. A mapping segment covers the text from its
 * generated column to the start of the next segment on the same line (or the end of the line); unmapped text is left out.
 */
export function outputBytesBySource(mappings: string, generated: string): Map<number, number> {
  const lines = generated.split("\n");
  const out = new Map<number, number>();
  let srcIdx = 0;
  let origLine = 0;
  let origCol = 0;
  let nameIdx = 0;
  mappings.split(";").forEach((lineMap, lineNo) => {
    const lineLen = lines[lineNo]?.length ?? 0;
    let genCol = 0;
    const segments: Array<{ col: number; src: number | undefined }> = [];
    for (const seg of lineMap.split(",")) {
      if (!seg) continue;
      const values: number[] = [];
      let shift = 0;
      let value = 0;
      for (const ch of seg) {
        const digit = B64_INDEX.get(ch);
        if (digit === undefined) break;
        value += (digit & 31) << shift;
        if (digit & 32) {
          shift += 5;
        } else {
          values.push(value & 1 ? -(value >> 1) : value >> 1);
          value = 0;
          shift = 0;
        }
      }
      if (values.length === 0) continue;
      genCol += values[0]!;
      if (values.length >= 4) {
        srcIdx += values[1]!;
        origLine += values[2]!;
        origCol += values[3]!;
        if (values.length >= 5) nameIdx += values[4]!;
        segments.push({ col: genCol, src: srcIdx });
      } else {
        segments.push({ col: genCol, src: undefined });
      }
    }
    segments.forEach((s, i) => {
      if (s.src === undefined) return;
      const end = i + 1 < segments.length ? segments[i + 1]!.col : lineLen;
      if (end > s.col) out.set(s.src, (out.get(s.src) ?? 0) + (end - s.col));
    });
  });
  void origLine;
  void origCol;
  void nameIdx;
  return out;
}
