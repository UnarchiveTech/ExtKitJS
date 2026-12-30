// Pure helpers for `bench/index/run.ts` (the weekly migration index), kept apart so they can be tested without cloning anything.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { median } from "../case-study-lib";

export type Tool = "wxt" | "plasmo" | "crxjs" | "webpack" | "toolbox" | "parcel" | "rollup" | "bedframe" | "extensionjs" | "other";

export interface Entry {
  /** `owner/name` on GitHub. */
  repo: string;
  tool: Tool;
  /** Commit to test. Without it the runner uses the default branch and records the commit it got. */
  sha?: string;
  /** Folder of the extension inside the repo (monorepos). */
  subdir?: string;
  /** The original tool's build script (defaults to `build`). */
  buildScript?: string;
  /** The original tool's build as a command, when no package.json script does it (for example a script that also type-checks). */
  buildCmd?: string[];
  /** Where the original tool writes the built extension, relative to the project, when it is not one of the usual folders. */
  outDir?: string;
  /** Run the projects' install scripts (off by default; some builds need a native binary or generated files). */
  installScripts?: boolean;
  /** Placeholder values a build refuses to start without. Never put real secrets here. */
  env?: Record<string, string>;
}

export type Verdict = "pass" | "parity-differs" | "migrate-failed" | "extkit-build-failed" | "original-failed" | "install-failed" | "clone-failed";

export interface Result {
  repo: string;
  tool: Tool;
  sha?: string;
  verdict: Verdict;
  /** One line saying why, for grouping failures. */
  cause?: string;
  originalMs?: number;
  extkitMs?: number;
  originalBytes?: number;
  extkitBytes?: number;
}

const REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
/** Only plain `owner/name` and a 40-character commit are accepted, so nothing from the list reaches a git option or a shell. */
export function validateEntry(e: Entry): string | undefined {
  if (!REPO.test(e.repo) || e.repo.includes("..")) return `bad repo name: ${e.repo}`;
  if (e.sha !== undefined && !/^[0-9a-f]{40}$/.test(e.sha)) return `bad sha for ${e.repo}`;
  if (e.subdir !== undefined && (e.subdir.startsWith("/") || e.subdir.split("/").includes(".."))) return `bad subdir for ${e.repo}`;
  if (e.buildScript !== undefined && !/^[A-Za-z0-9:_.-]+$/.test(e.buildScript)) return `bad build script for ${e.repo}`;
  if (e.buildCmd !== undefined && (!e.buildCmd.length || e.buildCmd.some((t) => !/^[A-Za-z0-9@:_./=-]+$/.test(t) || t.startsWith("-")))) return `bad build command for ${e.repo}`;
  if (e.outDir !== undefined && (e.outDir.startsWith("/") || e.outDir.split("/").includes(".."))) return `bad outDir for ${e.repo}`;
  return undefined;
}

/** The build tool a package.json points at, by its dependencies. */
export function detectTool(pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }): Tool {
  const has = (n: string) => n in (pkg.dependencies ?? {}) || n in (pkg.devDependencies ?? {});
  if (has("wxt")) return "wxt";
  if (has("plasmo")) return "plasmo";
  if (has("@crxjs/vite-plugin")) return "crxjs";
  if (has("extension")) return "extensionjs";
  if (has("@bedframe/core")) return "bedframe";
  if (has("webextension-toolbox")) return "toolbox";
  if (has("rollup-plugin-chrome-extension")) return "rollup";
  if (has("parcel") || has("@parcel/config-webextension")) return "parcel";
  if (has("webpack")) return "webpack";
  return "other";
}

/** Folders a tool usually writes its built extension to. */
const OUTPUTS = [".output/chrome-mv3", "build/chrome-mv3-prod", "dist", "build", "build/chrome", "dist/chrome", "extension", "out"];

/** The first folder that holds a `manifest.json`, so the original tool's output can be measured. */
export function findOriginalOutput(root: string, candidates = OUTPUTS): string | undefined {
  return candidates.map((c) => join(root, c)).find((d) => existsSync(join(d, "manifest.json")));
}

export function dirBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    total += statSync(abs).isDirectory() ? dirBytes(abs) : name.endsWith(".map") ? 0 : statSync(abs).size;
  }
  return total;
}

/** Strips paths, hashes and numbers so the same failure from different projects groups together. */
export function causeKey(message: string): string {
  const line = message.split("\n").map((l) => l.trim()).find(Boolean) ?? "unknown";
  return line.replace(/\/[^\s:'"]+/g, "<path>").replace(/\b[0-9a-f]{7,40}\b/g, "<hash>").replace(/\d+/g, "N").slice(0, 120);
}

export interface Summary {
  total: number;
  counts: Record<string, number>;
  /** pass / (all except original-failed, clone-failed, install-failed): what ExtKit is responsible for. */
  passRate: number | undefined;
  /** Median original build time / ExtKit build time, over the extensions that built on both sides. */
  medianSpeedup: number | undefined;
  /** Median ExtKit output size / original output size. */
  medianSizeRatio: number | undefined;
  byTool: Record<string, { total: number; pass: number }>;
  /** Failure causes, most common first. */
  causes: Array<{ cause: string; count: number; examples: string[] }>;
}

const OUT_OF_SCOPE: Verdict[] = ["original-failed", "clone-failed", "install-failed"];

export function summarize(results: Result[]): Summary {
  const counts: Record<string, number> = {};
  const byTool: Summary["byTool"] = {};
  const causes = new Map<string, { count: number; examples: string[] }>();
  for (const r of results) {
    counts[r.verdict] = (counts[r.verdict] ?? 0) + 1;
    const t = (byTool[r.tool] ??= { total: 0, pass: 0 });
    t.total++;
    if (r.verdict === "pass") t.pass++;
    if (r.verdict !== "pass" && r.cause) {
      const key = `${r.verdict}: ${causeKey(r.cause)}`;
      const c = causes.get(key) ?? { count: 0, examples: [] };
      c.count++;
      if (c.examples.length < 3) c.examples.push(r.repo);
      causes.set(key, c);
    }
  }
  const scope = results.filter((r) => !OUT_OF_SCOPE.includes(r.verdict));
  const both = results.filter((r) => r.originalMs && r.extkitMs);
  const sized = results.filter((r) => r.originalBytes && r.extkitBytes);
  return {
    total: results.length,
    counts,
    passRate: scope.length ? scope.filter((r) => r.verdict === "pass").length / scope.length : undefined,
    medianSpeedup: both.length ? median(both.map((r) => r.originalMs! / r.extkitMs!)) : undefined,
    medianSizeRatio: sized.length ? median(sized.map((r) => r.extkitBytes! / r.originalBytes!)) : undefined,
    byTool,
    causes: [...causes].map(([cause, v]) => ({ cause, ...v })).sort((a, b) => b.count - a.count),
  };
}

export function renderSummary(s: Summary): string {
  const pct = (n: number | undefined) => (n === undefined ? "n/a" : `${(n * 100).toFixed(1)}%`);
  const lines = [
    `Tested ${s.total} extensions. Migration pass rate: ${pct(s.passRate)} (original build failures, install failures and clone failures are left out and counted below).`,
    `Median build speed-up: ${s.medianSpeedup ? s.medianSpeedup.toFixed(1) + "x" : "n/a"}. Median output size vs original: ${pct(s.medianSizeRatio)}.`,
    "",
    "| Verdict | Count |",
    "| --- | ---: |",
    ...Object.entries(s.counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "| Tool | Tested | Passed |",
    "| --- | ---: | ---: |",
    ...Object.entries(s.byTool).map(([k, v]) => `| ${k} | ${v.total} | ${v.pass} |`),
  ];
  if (s.causes.length) {
    lines.push("", "| Failure cause | Count | Examples |", "| --- | ---: | --- |", ...s.causes.map((c) => `| ${c.cause} | ${c.count} | ${c.examples.join(", ")} |`));
  }
  return lines.join("\n") + "\n";
}

/** Environment for third-party code: nothing from the user's shell except what a build needs. */
export function cleanEnv(base: Record<string, string | undefined>, home: string, cacheDir?: string): Record<string, string> {
  const keep = ["PATH", "TMPDIR", "LANG", "TERM"];
  const env: Record<string, string> = { HOME: home, CI: "1", NO_COLOR: "1" };
  if (cacheDir) env.BUN_INSTALL_CACHE_DIR = cacheDir;
  for (const k of keep) if (base[k]) env[k] = base[k]!;
  return env;
}

/** `owner/name` from the first GitHub repository link in a text, or undefined. Pages like github.com/orgs/x or /sponsors/x are not repositories. */
export function extractGithubRepo(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const re = /github\.com\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
  for (const m of text.matchAll(re)) {
    const owner = m[1]!;
    if (["orgs", "sponsors", "topics", "marketplace", "settings", "apps", "features", "about"].includes(owner.toLowerCase())) continue;
    const name = m[2]!.replace(/\.git$/, "").replace(/[.]+$/, "");
    if (name) return `${owner}/${name}`;
  }
  return undefined;
}

export interface Candidate {
  repo: string;
  tool: Tool;
  stars: number;
  /** Firefox average daily users, when the candidate came from Firefox Add-ons. */
  users?: number;
  /** Last push, ISO date. */
  pushed: string;
  archived: boolean;
  subdir?: string;
}

/** The published selection rule: not archived, pushed within `maxAgeDays`, a known build tool; ranked by users then stars; a quota per tool. */
export function selectCandidates(all: Candidate[], quotas: Partial<Record<Tool, number>>, now: Date, maxAgeDays = 365): Candidate[] {
  const cutoff = now.getTime() - maxAgeDays * 86_400_000;
  const seen = new Set<string>();
  const eligible = all
    .filter((c) => !c.archived && c.tool !== "other" && Date.parse(c.pushed) >= cutoff)
    .filter((c) => (seen.has(c.repo.toLowerCase()) ? false : (seen.add(c.repo.toLowerCase()), true)));
  const rank = (a: Candidate, b: Candidate) => (b.users ?? 0) - (a.users ?? 0) || b.stars - a.stars || a.repo.localeCompare(b.repo);
  const taken: Partial<Record<Tool, number>> = {};
  const out: Candidate[] = [];
  for (const c of eligible.sort(rank)) {
    const quota = quotas[c.tool];
    if (quota === undefined || (taken[c.tool] ?? 0) >= quota) continue;
    taken[c.tool] = (taken[c.tool] ?? 0) + 1;
    out.push(c);
  }
  return out;
}

const BUILD_SCRIPT_ORDER = ["build", "build:chrome", "build:prod:chrome", "build:production", "build:prod", "build:extension", "dist", "package"];
/** The package.json script that builds the extension, when the list does not name one. */
export function pickBuildScript(scripts: Record<string, string> | undefined): string | undefined {
  if (!scripts) return undefined;
  return BUILD_SCRIPT_ORDER.find((n) => typeof scripts[n] === "string");
}

/**
 * The folder a build just wrote its extension to: the most recently written `manifest.json` outside sources and dependencies,
 * newer than `sinceMs`. Prefers the Chrome output when a tool writes one folder per browser.
 */
export function findBuiltManifestDir(root: string, sinceMs: number, maxDepth = 5): string | undefined {
  const SKIP = new Set(["node_modules", ".git", "src", "public", "test", "tests", "__tests__", "e2e", ".wxt", ".plasmo"]);
  const hits: Array<{ dir: string; mtime: number }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      let st;
      try { st = statSync(abs); } catch { continue; }
      if (st.isDirectory()) {
        if (!SKIP.has(name)) walk(abs, depth + 1);
      } else if (name === "manifest.json" && st.mtimeMs >= sinceMs) {
        hits.push({ dir, mtime: st.mtimeMs });
      }
    }
  };
  walk(root, 0);
  const isChrome = (d: string) => /chrome|chromium/i.test(d) && !/firefox|safari|edge|opera/i.test(d);
  const sorted = hits.sort((a, b) => Number(isChrome(b.dir)) - Number(isChrome(a.dir)) || b.mtime - a.mtime);
  return sorted[0]?.dir;
}

/** Output of a failed install that comes from the network, not from the project: worth trying again. */
export function isNetworkError(text: string): boolean {
  return /DNSResolveFailed|Could not resolve host|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|Connection reset|Connection timed out|Integrity check failed|FailedToOpenSocket|ConnectionRefused|503 Service|502 Bad Gateway|429 Too Many/i.test(text);
}
