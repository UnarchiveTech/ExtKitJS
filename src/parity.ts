import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { buildExtension } from "./build";
import { loadConfig } from "./config";
import { explainManifestPermissions } from "./manifest";
import type { BrowserTarget, BuildPluginPassReport, EntrypointKind, ManifestVersion } from "./types";

export interface ParityDiffItem {
  index?: number;
  field: string;
  expected: unknown;
  actual: unknown;
}

export interface BuildParityReport {
  expectedDir: string;
  actualDir: string;
  compatible: boolean;
  permissions: { added: string[]; removed: string[] };
  permissionReasons: Record<string, string[]>;
  hostPermissions: { added: string[]; removed: string[] };
  background: { expected: unknown; actual: unknown; match: boolean };
  pages: Record<string, { expected?: string; actual?: string; match: boolean }>;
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
    sharedCount: number;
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

function extractPages(m: Record<string, any>): Record<string, string | undefined> {
  return {
    popup: m.action?.default_popup ?? m.browser_action?.default_popup,
    options: m.options_ui?.page ?? m.options_page,
    sidepanel: m.side_panel?.default_path ?? m.sidebar_action?.default_panel,
    newtab: m.chrome_url_overrides?.newtab,
    devtools: m.devtools_page,
    sandbox: Array.isArray(m.sandbox?.pages) ? m.sandbox.pages[0] : undefined,
  };
}

function extractWarResources(m: Record<string, any>): string[] {
  if (!Array.isArray(m.web_accessible_resources)) return [];
  const res = new Set<string>();
  for (const item of m.web_accessible_resources) {
    if (typeof item === "string") res.add(item);
    else if (item && Array.isArray(item.resources)) {
      for (const r of item.resources) if (typeof r === "string") res.add(r);
    }
  }
  return [...res].sort();
}

/**
 * Compares two built extension output directories (e.g. WXT vs Bunext) and reports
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

  const expM = (await Bun.file(expManifestPath).json()) as Record<string, any>;
  const actM = (await Bun.file(actManifestPath).json()) as Record<string, any>;

  const expPerms = new Set<string>(Array.isArray(expM.permissions) ? expM.permissions : []);
  const actPerms = new Set<string>(Array.isArray(actM.permissions) ? actM.permissions : []);
  const permissions = {
    added: [...actPerms].filter((p) => !expPerms.has(p)).sort(),
    removed: [...expPerms].filter((p) => !actPerms.has(p)).sort(),
  };
  const permissionReasons = explainManifestPermissions(actM, {
    hasSidepanel: Boolean(actM.side_panel || actM.sidebar_action),
    hasDnr: Boolean(actM.declarative_net_request),
  });

  const expHosts = new Set<string>(Array.isArray(expM.host_permissions) ? expM.host_permissions : []);
  const actHosts = new Set<string>(Array.isArray(actM.host_permissions) ? actM.host_permissions : []);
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

  const expCs = Array.isArray(expM.content_scripts) ? (expM.content_scripts as any[]) : [];
  const actCs = Array.isArray(actM.content_scripts) ? (actM.content_scripts as any[]) : [];
  const scopeDiffs: ParityDiffItem[] = [];
  const maxCs = Math.max(expCs.length, actCs.length);
  for (let i = 0; i < maxCs; i++) {
    const e = expCs[i];
    const a = actCs[i];
    if (!e || !a) {
      scopeDiffs.push({ index: i, field: "entry", expected: e ?? null, actual: a ?? null });
      continue;
    }
    for (const field of ["matches", "exclude_matches", "run_at", "world", "all_frames"]) {
      if (JSON.stringify(e[field] ?? null) !== JSON.stringify(a[field] ?? null)) {
        scopeDiffs.push({ index: i, field, expected: e[field], actual: a[field] });
      }
    }
  }

  const expWar = extractWarResources(expM);
  const actWar = new Set(extractWarResources(actM));
  const missingResources = expWar.filter((r) => !actWar.has(r));

  const warScopeMap = (m: Record<string, any>) => {
    const map = new Map<string, string[]>();
    if (!Array.isArray(m.web_accessible_resources)) return map;
    for (const item of m.web_accessible_resources) {
      if (item && typeof item === "object" && Array.isArray(item.resources)) {
        const matches = Array.isArray(item.matches) ? [...item.matches].sort() : [];
        for (const r of item.resources) {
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
  const onlyInExpected = [...expFiles].filter((f) => !actFiles.has(f)).sort();
  const onlyInActual = [...actFiles].filter((f) => !expFiles.has(f)).sort();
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

  const pageMissing = Object.values(pages).some((p) => !p.match);
  const compatible =
    permissions.added.length === 0 &&
    permissions.removed.length === 0 &&
    hostPermissions.added.length === 0 &&
    hostPermissions.removed.length === 0 &&
    bgMatch &&
    scopeDiffs.length === 0 &&
    warScopeDiffs.length === 0 &&
    missingResources.length === 0 &&
    missingReferencedFiles.length === 0 &&
    !pageMissing;

  const summary: string[] = [];
  summary.push(`Parity: ${compatible ? "COMPATIBLE" : "DIFFS DETECTED"}`);
  if (permissions.added.length || permissions.removed.length) {
    summary.push(`Permissions: +[${permissions.added.join(", ")}] -[${permissions.removed.join(", ")}]`);
  }
  if (hostPermissions.added.length || hostPermissions.removed.length) {
    summary.push(`Host permissions: +[${hostPermissions.added.join(", ")}] -[${hostPermissions.removed.join(", ")}]`);
  }
  if (!bgMatch) summary.push(`Background differs (expected=${JSON.stringify(expBg)}, actual=${JSON.stringify(actBg)})`);
  if (scopeDiffs.length > 0) summary.push(`Content script scope diffs: ${scopeDiffs.length}`);
  if (missingResources.length > 0) summary.push(`Missing WAR resources: ${missingResources.join(", ")}`);
  if (warScopeDiffs.length > 0) summary.push(`WAR scope diffs: ${warScopeDiffs.length}`);
  if (missingReferencedFiles.length > 0) {
    summary.push(`Missing referenced files: ${missingReferencedFiles.join(", ")}`);
  }

  return {
    expectedDir: absExpected,
    actualDir: absActual,
    compatible,
    permissions,
    permissionReasons,
    hostPermissions,
    background: { expected: expBg, actual: actBg, match: bgMatch },
    pages,
    contentScripts: { expectedCount: expCs.length, actualCount: actCs.length, scopeDiffs },
    webAccessibleResources: {
      expectedCount: expWar.length,
      actualCount: actWar.size,
      missingResources,
      scopeDiffs: warScopeDiffs,
    },
    missingReferencedFiles,
    files: { onlyInExpected, onlyInActual, sharedCount },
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
  options: { browser?: BrowserTarget; manifestVersion?: ManifestVersion } = {},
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

  const manifest = (await Bun.file(res.manifestPath).json()) as Record<string, any>;
  const relOutputs = res.outputs.map((p) => relative(res.outDir, p).replaceAll("\\", "/"));

  let format: EntrypointInspectResult["format"] = ep.isHtml ? "html" : "esm";
  let emittedFiles: string[] = [];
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
    const csList = Array.isArray(manifest.content_scripts) ? (manifest.content_scripts as any[]) : [];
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
