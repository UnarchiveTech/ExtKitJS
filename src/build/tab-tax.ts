// Per-surface "Tab Tax" Advisor: ranks every extension surface (content scripts, background, extension pages)
// by what it actually costs users — factoring in match breadth, `run_at`, `all_frames`, static imports, and
// heavy packages — rather than just raw bundle bytes.
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { packageBytes, importedByText, type OutputInputs } from "./size";

export type TabTaxSurfaceKind = "content-script" | "background" | "page";
export type TabTaxTier = "critical" | "high" | "medium" | "low";

export interface TabTaxPackageEntry {
  name: string;
  bytes: number;
}

export interface TabTaxSurface {
  kind: TabTaxSurfaceKind;
  file: string;
  bytes: number;
  /** Estimated JS parse + compile overhead in ms (rough heuristic: ~1 ms per 10 KB on a typical page load). */
  estimatedParseMs: number;
  /** Cost multiplier reflecting how often / how early the surface runs. */
  multiplier: number;
  /** Weighted cost score (bytes / 1024 * multiplier), rounded to 1 decimal. */
  score: number;
  tier: TabTaxTier;
  matches?: string[];
  runAt?: string;
  allFrames?: boolean;
  world?: string;
  /** Human-readable description of when the user pays this cost. */
  frequency: string;
  topPackages: TabTaxPackageEntry[];
  /** Actionable one-line advice referencing concrete packages and static importers. */
  verdict: string;
}

export interface TabTaxReport {
  surfaces: TabTaxSurface[];
  totalBytes: number;
  contentScriptBytes: number;
  backgroundBytes: number;
  pageBytes: number;
  worstTier: TabTaxTier;
  verdicts: string[];
}

interface ManifestContentScript {
  matches?: unknown;
  js?: unknown;
  run_at?: unknown;
  all_frames?: unknown;
  world?: unknown;
}

const ALL_SITES = /^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*)$/;
const BROAD_HOST = /^https?:\/\/\*\.[^/]+\/\*$/;

const kb = (n: number): string => (n < 10_240 ? `${(n / 1024).toFixed(1)} KB` : `${Math.round(n / 1024)} KB`);

/** Rough heuristic for JS parse + compile time on a mid-range laptop CPU (~1 ms per 10 KB). */
export const estimateParseMs = (bytes: number): number => Math.round((bytes / 10_240) * 10) / 10;

function reachMultiplier(matches: string[]): { factor: number; label: string } {
  if (matches.some((m) => ALL_SITES.test(m))) {
    return { factor: 4, label: "every page the user opens" };
  }
  if (matches.some((m) => BROAD_HOST.test(m))) {
    return { factor: 2.5, label: `all subdomains matching ${matches.slice(0, 2).join(", ")}` };
  }
  if (matches.length > 3) {
    return { factor: 1.8, label: `${matches.length} site patterns (${matches.slice(0, 2).join(", ")}, ...)` };
  }
  return {
    factor: 1.2,
    label: matches.length > 0 ? matches.join(", ") : "matched pages",
  };
}

function tierFor(score: number): TabTaxTier {
  if (score >= 400) return "critical";
  if (score >= 180) return "high";
  if (score >= 60) return "medium";
  return "low";
}

const TIER_RANK: Record<TabTaxTier, number> = { critical: 3, high: 2, medium: 1, low: 0 };

function topPackagesOf(outs: OutputInputs[]): TabTaxPackageEntry[] {
  const sums = new Map<string, number>();
  for (const o of outs) {
    for (const p of packageBytes(o)) sums.set(p.name, (sums.get(p.name) ?? 0) + p.bytes);
  }
  return [...sums]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5);
}

function closureOf(start: OutputInputs[], all: Map<string, OutputInputs>): OutputInputs[] {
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

function buildContentVerdict(opts: {
  file: string;
  bytes: number;
  matches: string[];
  runAt: string;
  allFrames: boolean;
  topPackages: TabTaxPackageEntry[];
  detail?: OutputInputs | undefined;
}): string {
  const top = opts.topPackages[0];
  const everywhere = opts.matches.some((m) => ALL_SITES.test(m));
  const scope = everywhere ? "every page load" : `every load of ${opts.matches.slice(0, 2).join(", ") || "matched pages"}`;
  const timing = opts.runAt === "document_start" ? " at document_start (blocks before DOM ready)" : "";
  const frames = opts.allFrames ? " across every iframe" : "";
  if (top && top.bytes >= 15 * 1024) {
    const importers = opts.detail ? importedByText(opts.detail, [top.name]) : "";
    const savings = `removes ${kb(top.bytes)} (~${estimateParseMs(top.bytes)} ms parse) from ${scope}${timing}${frames}`;
    return `Move "${top.name}" behind dynamic import() or into the background — ${savings}.${importers}`;
  }
  if (opts.runAt === "document_start" && opts.bytes >= 25 * 1024) {
    return `${opts.file} runs ${kb(opts.bytes)} at document_start on ${scope}${frames}; defer non-critical work to document_idle or dynamic import().`;
  }
  return `${opts.file} adds ${kb(opts.bytes)} (~${estimateParseMs(opts.bytes)} ms parse) on ${scope}${timing}${frames}.`;
}

/**
 * Analyzes per-surface runtime cost across content scripts, background service worker, and extension pages.
 * Works purely over a built `manifest.json` and optional bundler `OutputInputs[]` metafiles.
 */
export function analyzeTabTax(input: {
  outDir: string;
  manifest: Record<string, unknown>;
  contentOutputs?: OutputInputs[];
  backgroundOutputs?: OutputInputs[];
  pageOutputs?: OutputInputs[];
}): TabTaxReport {
  const surfaces: TabTaxSurface[] = [];
  const contentByFile = new Map((input.contentOutputs ?? []).map((o) => [o.file, o]));
  const scripts = Array.isArray(input.manifest.content_scripts)
    ? (input.manifest.content_scripts as ManifestContentScript[])
    : [];

  const seenContent = new Set<string>();
  let contentScriptBytes = 0;

  for (const cs of scripts) {
    const js = Array.isArray(cs.js) ? cs.js.filter((x): x is string => typeof x === "string") : [];
    const matches = Array.isArray(cs.matches) ? cs.matches.filter((x): x is string => typeof x === "string") : [];
    const runAt = typeof cs.run_at === "string" ? cs.run_at : "document_idle";
    const allFrames = cs.all_frames === true;
    const world = typeof cs.world === "string" ? cs.world : "ISOLATED";

    const reach = reachMultiplier(matches);
    const runAtFactor = runAt === "document_start" ? 2 : runAt === "document_end" ? 1.4 : 1;
    const frameFactor = allFrames ? 1.5 : 1;
    const multiplier = Math.round(reach.factor * runAtFactor * frameFactor * 100) / 100;

    for (const rel of js) {
      if (seenContent.has(rel)) continue;
      seenContent.add(rel);
      const abs = join(input.outDir, rel);
      const detail = contentByFile.get(basename(rel));
      const bytes = existsSync(abs) ? statSync(abs).size : (detail?.bytes ?? 0);
      contentScriptBytes += bytes;
      const score = Math.round((bytes / 1024) * multiplier * 10) / 10;
      const topPackages = detail ? topPackagesOf([detail]) : [];
      surfaces.push({
        kind: "content-script",
        file: rel,
        bytes,
        estimatedParseMs: estimateParseMs(bytes),
        multiplier,
        score,
        tier: tierFor(score),
        matches,
        runAt,
        allFrames,
        world,
        frequency: `Injected on ${reach.label} at ${runAt}${allFrames ? " (all frames)" : ""}`,
        topPackages,
        verdict: buildContentVerdict({ file: rel, bytes, matches, runAt, allFrames, topPackages, detail }),
      });
    }
  }

  // Background / service worker
  let backgroundBytes = 0;
  const bgOuts = input.backgroundOutputs ?? [];
  if (bgOuts.length > 0) {
    backgroundBytes = bgOuts.reduce((a, o) => a + o.bytes, 0);
  } else {
    const bg = input.manifest.background as { service_worker?: string; scripts?: string[] } | undefined;
    const bgFiles = [
      ...(typeof bg?.service_worker === "string" ? [bg.service_worker] : []),
      ...(Array.isArray(bg?.scripts) ? bg.scripts.filter((x): x is string => typeof x === "string") : []),
    ];
    for (const rel of bgFiles) {
      const abs = join(input.outDir, rel);
      if (existsSync(abs)) backgroundBytes += statSync(abs).size;
    }
  }
  if (backgroundBytes > 0) {
    const multiplier = 1.5;
    const score = Math.round((backgroundBytes / 1024) * multiplier * 10) / 10;
    const topPackages = topPackagesOf(bgOuts);
    const top = topPackages[0];
    const verdict =
      top && top.bytes >= 30 * 1024
        ? `Lazy-load "${top.name}" inside the event handler that needs it — saves ${kb(top.bytes)} (~${estimateParseMs(top.bytes)} ms) on every service-worker wake.`
        : `Background parses ${kb(backgroundBytes)} (~${estimateParseMs(backgroundBytes)} ms) on every service-worker wake.`;
    surfaces.push({
      kind: "background",
      file: "background",
      bytes: backgroundBytes,
      estimatedParseMs: estimateParseMs(backgroundBytes),
      multiplier,
      score,
      tier: tierFor(score),
      frequency: "Parsed on every service-worker wake after idle",
      topPackages,
      verdict,
    });
  }

  // Extension pages
  let pageBytes = 0;
  const pageOuts = input.pageOutputs ?? [];
  if (pageOuts.length > 0) {
    const all = new Map(pageOuts.map((o) => [o.id ?? o.file, o]));
    const byEntry = new Map<string, OutputInputs[]>();
    for (const o of pageOuts) {
      if (o.entryPoint) byEntry.set(o.entryPoint, [...(byEntry.get(o.entryPoint) ?? []), o]);
    }
    for (const [entry, starts] of byEntry) {
      if (!entry.endsWith(".html")) continue;
      const loaded = closureOf(starts, all);
      const bytes = loaded.reduce((a, o) => a + o.bytes, 0);
      pageBytes += bytes;
      const label = entry.replace(/^\.\//, "");
      const score = Math.round((bytes / 1024) * 10) / 10;
      const topPackages = topPackagesOf(loaded);
      const top = topPackages[0];
      const verdict =
        top && bytes >= 250 * 1024
          ? `Split "${top.name}" (${kb(top.bytes)}) with import() so ${label} renders faster on open.`
          : `${label} loads ${kb(bytes)} (~${estimateParseMs(bytes)} ms parse) each time the page opens.`;
      surfaces.push({
        kind: "page",
        file: label,
        bytes,
        estimatedParseMs: estimateParseMs(bytes),
        multiplier: 1,
        score,
        tier: tierFor(score),
        frequency: "Loaded each time the extension page opens",
        topPackages,
        verdict,
      });
    }
  }

  surfaces.sort((a, b) => b.score - a.score);
  const worstTier = surfaces.reduce<TabTaxTier>(
    (acc, s) => (TIER_RANK[s.tier] > TIER_RANK[acc] ? s.tier : acc),
    "low",
  );
  const verdicts = surfaces
    .filter((s) => s.tier === "critical" || s.tier === "high" || (s.kind === "content-script" && s.bytes >= 25 * 1024))
    .map((s) => s.verdict);

  return {
    surfaces,
    totalBytes: contentScriptBytes + backgroundBytes + pageBytes,
    contentScriptBytes,
    backgroundBytes,
    pageBytes,
    worstTier,
    verdicts,
  };
}

export function formatTabTaxReport(report: TabTaxReport): string {
  const lines = [
    `ExtKit Tab Tax Advisor (worst tier: ${report.worstTier.toUpperCase()})`,
    `  totals: content ${kb(report.contentScriptBytes)}, background ${kb(report.backgroundBytes)}, pages ${kb(report.pageBytes)}`,
  ];
  if (report.surfaces.length === 0) {
    lines.push("  No JS surfaces found in manifest.");
    return lines.join("\n");
  }
  lines.push("");
  for (const s of report.surfaces) {
    lines.push(
      `  [${s.tier.toUpperCase()}] ${s.file} (${s.kind}) — ${kb(s.bytes)} · ~${s.estimatedParseMs} ms parse · ×${s.multiplier} (${s.score})`,
    );
    lines.push(`    when: ${s.frequency}`);
    if (s.topPackages.length > 0) {
      lines.push(`    deps: ${s.topPackages.slice(0, 3).map((p) => `${p.name} (${kb(p.bytes)})`).join(", ")}`);
    }
    lines.push(`    tip:  ${s.verdict}`);
  }
  lines.push("");
  lines.push("  Note: parse times are a rough heuristic (~1 ms per 10 KB); run `extkit perf` for real-browser timings.");
  return lines.join("\n");
}
