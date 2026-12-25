// Size advice from the content script bundles: which ones are heavy, what is in them, how many pages pay for them,
// and packages that were bundled twice. Pure over the metafiles the content passes record and the built manifest.
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { own } from "../util/own";
import type { BuildFinding } from "../types";

/** What one Bun.build output contained: its size and the bytes each input file adds to it. */
export interface OutputInputs {
  /** File name of the output, without a directory. */
  file: string;
  /** The output's path as the metafile names it; `imports` refers to other outputs by this. */
  id?: string | undefined;
  bytes: number;
  inputs: Record<string, number>;
  /** The entry this output belongs to (an `.html` file for a page and the chunk it loads). */
  entryPoint?: string;
  /** Outputs this one loads with a static `import` (dynamic ones are not paid up front). */
  imports?: string[];
  /** Package -> your own files that import it with a static `import` (the places to switch to `import()`). */
  importers?: Record<string, string[]>;
}

export interface SizeOptions {
  /** Content script size, in KB, above which a warning is raised. Default 100. */
  contentScriptKb?: number;
  /** Background script size, in KB. The service worker is parsed again each time the browser wakes it. Default 300. */
  backgroundKb?: number;
  /** JavaScript one extension page (popup, options, side panel) loads, in KB, shared chunks included. Default 500. */
  pageKb?: number;
}

const DEFAULT_KB = 100;

/** Reads a Bun metafile into the shape above. Tolerates a missing or odd metafile. */
export function outputsFromMetafile(meta: unknown): OutputInputs[] {
  type Raw = { bytes?: number; entryPoint?: string; imports?: Array<{ path?: string; kind?: string }>; inputs?: Record<string, { bytesInOutput?: number }> };
  const outputs = (meta as { outputs?: Record<string, Raw> } | undefined)?.outputs;
  if (!outputs) return [];
  // Which of your files import which package: the metafile lists what every input imports, and a dynamic import is not one to fix.
  const inputsMeta = ((meta as { inputs?: Record<string, { imports?: Array<{ path?: string; kind?: string }> }> }).inputs ?? {});
  const importers: Record<string, string[]> = {};
  for (const [from, info] of Object.entries(inputsMeta)) {
    if (packageOf(from)) continue;
    for (const imp of info.imports ?? []) {
      if (imp.kind !== "import-statement" || !imp.path) continue;
      const pkg = packageOf(imp.path);
      if (!pkg) continue;
      const list = (importers[pkg] ??= []);
      if (!list.includes(from)) list.push(from);
    }
  }
  return Object.entries(outputs)
    .filter(([file]) => file.endsWith(".js") || file.endsWith(".mjs"))
    .map(([file, o]) => ({
      file: basename(file),
      id: file,
      bytes: o.bytes ?? 0,
      inputs: Object.fromEntries(Object.entries(o.inputs ?? {}).map(([p, v]) => [p, v.bytesInOutput ?? 0])),
      ...(o.entryPoint ? { entryPoint: o.entryPoint } : {}),
      imports: (o.imports ?? []).filter((i) => i.kind === "import-statement" && i.path).map((i) => i.path!),
      importers,
    }));
}

/** `node_modules/@a/b/x.js` becomes `@a/b`; the nearest `node_modules` wins. Undefined for your own code. */
export function packageOf(path: string): string | undefined {
  const norm = path.replaceAll("\\", "/");
  const i = norm.lastIndexOf("node_modules/");
  if (i < 0) return undefined;
  const parts = norm.slice(i + "node_modules/".length).split("/");
  return parts[0]?.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : parts[0];
}

/** The install path of the package, so two copies of one package can be told apart. */
function installRoot(path: string): string {
  const norm = path.replaceAll("\\", "/");
  const i = norm.lastIndexOf("node_modules/");
  const pkg = packageOf(norm)!;
  return norm.slice(0, i + "node_modules/".length) + pkg;
}

/** Bundled package, bytes it adds to this output. Sorted largest first. */
export function packageBytes(o: OutputInputs): Array<{ name: string; bytes: number }> {
  const sums = new Map<string, number>();
  for (const [path, bytes] of Object.entries(o.inputs)) {
    const pkg = packageOf(path);
    if (pkg) sums.set(pkg, (sums.get(pkg) ?? 0) + bytes);
  }
  return [...sums].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes);
}

/** Lighter packages that do the same common job. Only offered when the package is a real part of the bundle. */
const ALTERNATIVES: Record<string, string> = {
  moment: "dayjs or date-fns, or Intl.DateTimeFormat",
  "moment-timezone": "Intl.DateTimeFormat with the timeZone option",
  lodash: "native array and object methods, or lodash-es with named imports",
  jquery: "the DOM APIs; querySelector and fetch cover most uses",
  axios: "fetch",
  rxjs: "plain callbacks or async iterators",
  "core-js": "a target that already has the feature; it is rarely needed in an extension",
};

const kb = (n: number): string => (n < 10_240 ? `${(n / 1024).toFixed(1)} KB` : `${Math.round(n / 1024)} KB`);

const ALL_SITES = /^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*)$/;

interface ContentScriptEntry {
  matches?: unknown | undefined;
  js?: unknown;
}

/**
 * Findings about the content scripts of a built extension.
 *
 * - LARGE_CONTENT_SCRIPT: a content script over the limit, with the packages that make it up and how many sites run it.
 * - HEAVY_DEPENDENCY: a known heavy package, with a lighter alternative.
 * - DUPLICATE_DEPENDENCY: one package bundled from two install paths into the same file.
 */
export function analyzeContentSize(input: {
  outDir: string;
  manifest: Record<string, unknown>;
  outputs: OutputInputs[];
  options?: SizeOptions;
}): BuildFinding[] {
  const limit = (input.options?.contentScriptKb ?? DEFAULT_KB) * 1024;
  const findings: BuildFinding[] = [];
  const scripts = Array.isArray(input.manifest.content_scripts) ? (input.manifest.content_scripts as ContentScriptEntry[]) : [];
  const seenFiles = new Set<string>();
  const byFile = new Map(input.outputs.map((o) => [o.file, o]));

  for (const cs of scripts) {
    const js = Array.isArray(cs.js) ? cs.js.filter((x): x is string => typeof x === "string") : [];
    const matches = Array.isArray(cs.matches) ? cs.matches.filter((x): x is string => typeof x === "string") : [];
    for (const rel of js) {
      if (seenFiles.has(rel)) continue;
      seenFiles.add(rel);
      const abs = join(input.outDir, rel);
      const bytes = existsSync(abs) ? statSync(abs).size : (byFile.get(basename(rel))?.bytes ?? 0);
      const detail = byFile.get(basename(rel));
      const top = detail ? packageBytes(detail) : [];

      if (bytes > limit) {
        const everywhere = matches.some((m) => ALL_SITES.test(m));
        const where = everywhere
          ? "It is injected on every page the user opens."
          : `It is injected on every page matching ${matches.slice(0, 3).join(", ")}${matches.length > 3 ? ` and ${matches.length - 3} more` : ""}.`;
        const makeup = top.length > 0 ? ` Largest parts: ${top.slice(0, 3).map((p) => `${p.name} (${kb(p.bytes)})`).join(", ")}.${importedByText(detail!, top.slice(0, 3).map((p) => p.name))}` : "";
        findings.push({
          level: "warn",
          code: "LARGE_CONTENT_SCRIPT",
          file: rel,
          message: `${rel} is ${kb(bytes)}, over the ${kb(limit)} limit. ${where} The browser downloads and parses it for each one.${makeup}`,
        });
      }

      if (detail) findings.push(...dependencyFindings(rel, [detail]));
    }
  }
  return findings;
}

/** Heavy packages with a lighter option, and packages bundled from two install paths, across the outputs of one bundle. */
export function dependencyFindings(label: string, outs: OutputInputs[]): BuildFinding[] {
  const findings: BuildFinding[] = [];
  const bytesByPackage = new Map<string, number>();
  const roots = new Map<string, Map<string, number>>();
  for (const o of outs) {
    for (const [path, n] of Object.entries(o.inputs)) {
      const pkg = packageOf(path);
      if (!pkg) continue;
      bytesByPackage.set(pkg, (bytesByPackage.get(pkg) ?? 0) + n);
      const perRoot = roots.get(pkg) ?? new Map<string, number>();
      const root = installRoot(path);
      perRoot.set(root, (perRoot.get(root) ?? 0) + n);
      roots.set(pkg, perRoot);
    }
  }
  for (const [name, bytes] of [...bytesByPackage].sort((a, b) => b[1] - a[1])) {
    const alt = own(ALTERNATIVES, name);
    if (alt && bytes >= 10 * 1024) {
      findings.push({ level: "info", code: "HEAVY_DEPENDENCY", file: label, message: `${name} adds ${kb(bytes)} to ${label}. A lighter option: ${alt}.` });
    }
  }
  for (const [pkg, perRoot] of roots) {
    if (perRoot.size < 2) continue;
    const sizes = [...perRoot.values()].sort((a, b) => a - b);
    const extra = sizes.slice(0, -1).reduce((a, b) => a + b, 0);
    findings.push({
      level: "warn",
      code: "DUPLICATE_DEPENDENCY",
      file: label,
      message: `${pkg} is bundled ${perRoot.size} times into ${label} (${[...perRoot.keys()].map((r) => r.replace(/^.*?node_modules\//, "node_modules/")).join(", ")}); the extra copies add ${kb(extra)}.`,
    });
  }
  return findings;
}

const makeup = (outs: OutputInputs[]): string => {
  const sums = new Map<string, number>();
  for (const o of outs) for (const p of packageBytes(o)) sums.set(p.name, (sums.get(p.name) ?? 0) + p.bytes);
  const top = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const importers = outs.find((o) => o.importers)?.importers;
  const where = importers ? importedByText({ importers } as OutputInputs, top.map(([n]) => n)) : "";
  return top.length > 0 ? ` Largest parts: ${top.map(([n, b]) => `${n} (${kb(b)})`).join(", ")}.${where}` : "";
};

/**
 * The background script. A service worker is parsed again every time the browser wakes it, so its size is paid on
 * each wake, not once.
 */
export function analyzeBackgroundSize(input: { outputs: OutputInputs[]; options?: SizeOptions }): BuildFinding[] {
  if (input.outputs.length === 0) return [];
  const limit = (input.options?.backgroundKb ?? 300) * 1024;
  const total = input.outputs.reduce((a, o) => a + o.bytes, 0);
  const findings: BuildFinding[] = [];
  if (total > limit) {
    findings.push({
      level: "warn",
      code: "LARGE_BACKGROUND",
      file: "background",
      message: `The background script is ${kb(total)}, over the ${kb(limit)} limit. The browser parses it again every time it wakes the service worker (each event after it has been idle).${makeup(input.outputs)}`,
    });
  }
  return [...findings, ...dependencyFindings("background", input.outputs)];
}

/** The outputs one entry loads up front: its own, plus everything they statically import, once each. */
function closure(start: OutputInputs[], all: Map<string, OutputInputs>): OutputInputs[] {
  const seen = new Map<string, OutputInputs>();
  const queue = [...start];
  while (queue.length > 0) {
    const o = queue.pop()!;
    const key = o.id ?? o.file;
    if (seen.has(key)) continue;
    seen.set(key, o);
    for (const imp of o.imports ?? []) {
      const next = all.get(imp);
      if (next) queue.push(next);
    }
  }
  return [...seen.values()];
}

/**
 * Each extension page (popup, options, side panel...): the JavaScript it loads before it can run, with the shared
 * chunks it imports counted once. A page's bundle is paid on every open.
 */
export function analyzePageSize(input: { outputs: OutputInputs[]; options?: SizeOptions }): BuildFinding[] {
  const limit = (input.options?.pageKb ?? 500) * 1024;
  const all = new Map(input.outputs.map((o) => [o.id ?? o.file, o]));
  const byEntry = new Map<string, OutputInputs[]>();
  for (const o of input.outputs) if (o.entryPoint) byEntry.set(o.entryPoint, [...(byEntry.get(o.entryPoint) ?? []), o]);
  const findings: BuildFinding[] = [];
  for (const [entry, starts] of byEntry) {
    if (!entry.endsWith(".html")) continue;
    const loaded = closure(starts, all);
    const total = loaded.reduce((a, o) => a + o.bytes, 0);
    const label = entry.replace(/^\.\//, "");
    if (total > limit) {
      findings.push({
        level: "warn",
        code: "LARGE_PAGE",
        file: label,
        message: `${label} loads ${kb(total)} of JavaScript (${loaded.length} ${loaded.length === 1 ? "file" : "files"}), over the ${kb(limit)} limit. It is downloaded and run each time the page opens.${makeup(loaded)}`,
      });
    }
    findings.push(...dependencyFindings(label, loaded));
  }
  return findings;
}

/** "Imported by: src/a.ts (chart.js), src/b.ts (chart.js, zod)": where to put an `import()`; empty when nothing is known. */
export function importedByText(o: OutputInputs, packages: string[]): string {
  const byFile = new Map<string, string[]>();
  for (const pkg of packages) {
    for (const file of o.importers?.[pkg] ?? []) byFile.set(file, [...(byFile.get(file) ?? []), pkg]);
  }
  if (byFile.size === 0) return "";
  const shown = [...byFile].slice(0, 3).map(([file, pkgs]) => `${file} (${pkgs.join(", ")})`);
  return ` Imported statically by ${shown.join(", ")}${byFile.size > 3 ? ` and ${byFile.size - 3} more` : ""}; load it there with import() when it is needed.`;
}
