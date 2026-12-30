// Pure logic for the scheduled benchmark run (`bench/ci.ts`): what counts as a regression, and the Markdown it writes.
// No I/O, so it can be tested without installing a single competitor.
import type { BenchSummaryRow } from "./runners";

/** extkit must be at least this many times faster than each tool it is compared with, in the same run. */
export const MIN_SPEEDUP = 1.5;

/**
 * A saved file must be rebuilt within this many milliseconds on the benchmark runner. WXT rebuilds a content script in
 * about 290 ms on a developer machine, which is the number to stay under: this is what a developer feels on every save.
 */
export const MAX_DEV_SAVE_MS = 300;

/** `bench/rebuild.bench.ts`: time from saving a file in a running `extkit dev` to its rebuilt line, per kind of file. */
export interface DevSavePayload {
  fixture: string;
  saveToRebuilt: Record<string, { medianMs: number; minMs: number; maxMs: number }>;
  rebuildInternal?: Record<string, { medianMs: number }> | undefined;
}

export interface RunMeta {
  date: string;
  sha: string;
  bun: string;
  iterations: number;
  runner: { os: string; arch: string; cpu: string; cpus: number };
}

interface SuitePayload {
  versions?: Record<string, string | undefined> | undefined;
  results: BenchSummaryRow[];
}

export interface CaseStudyEntry {
  id: string;
  original?: { coldMs: number[]; error?: string };
  extkit?: { coldMs: number[]; error?: string };
  manifest?: { permissionsEqual: boolean; matchesEqual: boolean };
  dev?: { ok: boolean; firstMs?: number; rebuildMs?: number; manifestStable?: boolean; error?: string };
}

export interface CiRun {
  meta: RunMeta;
  compareAll?: SuitePayload | undefined;
  frameworks?: SuitePayload | undefined;
  toolbox?: SuitePayload | undefined;
  caseStudies?: { results: CaseStudyEntry[] } | undefined;
  devSave?: DevSavePayload | undefined;
}

export interface Speedup {
  suite: string;
  rival: string;
  extkit: string;
  rivalMs: number;
  extkitMs: number;
  speedup: number;
}

/** Which extkit row each tool is compared with. */
const COMPARE_ALL: Array<[string, string]> = [
  ["WXT", "extkit (WXT fixture)"],
  ["Extension.js", "extkit (WXT fixture)"],
  ["Plasmo", "extkit (Plasmo fixture)"],
];
const FRAMEWORKS: Array<[string, string]> = [
  ["CRXJS (Vite)", "ExtKit (crxjs)"],
  ["vite-plugin-web-extension", "ExtKit (webext)"],
  ["Bedframe", "ExtKit (webext)"],
];

/** The toolbox writes a zip on every build, so it is compared with `extkit pack`, which builds and zips too. */
const TOOLBOX: Array<[string, string]> = [["webextension-toolbox", "extkit pack (build + zip)"]];

export const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** Pairs that could not be measured are returned in `missing` (a tool that was not installed, or a run that failed). */
export function speedups(run: CiRun): { found: Speedup[]; missing: string[] } {
  const found: Speedup[] = [];
  const missing: string[] = [];
  const pair = (suite: string, rows: BenchSummaryRow[] | undefined, pairs: Array<[string, string]>) => {
    for (const [rival, ours] of pairs) {
      const a = rows?.find((r) => r.framework === rival);
      const b = rows?.find((r) => r.framework === ours);
      if (!a || !b) {
        missing.push(`${suite}: ${!a ? rival : ours} was not measured`);
        continue;
      }
      found.push({ suite, rival, extkit: ours, rivalMs: a.coldMs.median, extkitMs: b.coldMs.median, speedup: a.coldMs.median / b.coldMs.median });
    }
  };
  pair("compare-all", run.compareAll?.results, COMPARE_ALL);
  pair("frameworks", run.frameworks?.results, FRAMEWORKS);
  pair("toolbox", run.toolbox?.results, TOOLBOX);
  for (const c of run.caseStudies?.results ?? []) {
    if (!c.original?.coldMs.length || !c.extkit?.coldMs.length) continue;
    const o = median(c.original.coldMs);
    const e = median(c.extkit.coldMs);
    found.push({ suite: "case-studies", rival: c.id, extkit: "extkit", rivalMs: o, extkitMs: e, speedup: o / e });
  }
  if (!run.caseStudies?.results.length) missing.push("case-studies: no results");
  return { found, missing };
}

/** What makes the run fail. Empty means every gate passed. */
export function evaluateGates(run: CiRun): string[] {
  const { found, missing } = speedups(run);
  const failures = [...missing];
  for (const s of found) {
    if (s.speedup < MIN_SPEEDUP) {
      failures.push(
        `${s.suite}: extkit is only ${s.speedup.toFixed(2)}x faster than ${s.rival} (${Math.round(s.extkitMs)} ms against ${Math.round(s.rivalMs)} ms); the floor is ${MIN_SPEEDUP}x`,
      );
    }
  }
  if (!run.devSave) failures.push("dev-save: not measured");
  for (const [name, s] of Object.entries(run.devSave?.saveToRebuilt ?? {})) {
    if (s.medianMs > MAX_DEV_SAVE_MS) {
      failures.push(`dev-save: saving a ${name} takes ${Math.round(s.medianMs)} ms to rebuild; the ceiling is ${MAX_DEV_SAVE_MS} ms`);
    }
  }
  for (const c of run.caseStudies?.results ?? []) {
    if (c.extkit?.error) failures.push(`case-studies: ${c.id} does not build with extkit after migration`);
    else if (c.manifest && !(c.manifest.permissionsEqual && c.manifest.matchesEqual)) {
      failures.push(`case-studies: ${c.id} migrated with different permissions or content-script matches`);
    }
    if (c.dev && !c.dev.ok) failures.push(`case-studies: ${c.id} does not build the way extkit dev builds it`);
    else if (c.dev?.manifestStable === false) failures.push(`case-studies: ${c.id} gets a different manifest when one saved file is rebuilt`);
  }
  return failures;
}

const cleanVersion = (v: string | undefined) => (v ? v.replace(/[^\w.+-]/g, "").slice(0, 40) : "not installed");

export function renderSummary(run: CiRun, failures: string[]): string {
  const { found } = speedups(run);
  const m = run.meta;
  const lines: string[] = [];
  lines.push(`# Benchmarks ${m.date}`, "");
  lines.push(
    `${m.runner.os} ${m.runner.arch}, ${m.runner.cpus} x ${m.runner.cpu.replace(/[|`]/g, "")}. Bun ${cleanVersion(m.bun)}. Commit \`${m.sha.slice(0, 7)}\`. Median of ${m.iterations} cold builds, wall time including CLI start-up.`,
    "",
  );
  const versions = { ...run.compareAll?.versions, ...run.frameworks?.versions, ...run.toolbox?.versions };
  const vlist = Object.entries(versions).map(([k, v]) => `${k.replace(/[^\w.() -]/g, "")} ${cleanVersion(v)}`);
  if (vlist.length) lines.push(`Versions: ${vlist.join(", ")}.`, "");
  lines.push(failures.length ? `**${failures.length} gate${failures.length > 1 ? "s" : ""} failed**` : `All gates passed (extkit at least ${MIN_SPEEDUP}x faster than every tool, every migrated project builds).`, "");
  for (const f of failures) lines.push(`- ${f.replace(/[`|]/g, "'")}`);
  if (failures.length) lines.push("");
  for (const suite of ["compare-all", "frameworks", "toolbox", "case-studies"]) {
    const rows = found.filter((s) => s.suite === suite);
    if (!rows.length) continue;
    lines.push(`## ${suite}`, "", "| Tool | Tool (ms) | extkit (ms) | Faster by |", "| --- | ---: | ---: | ---: |");
    for (const r of rows) lines.push(`| ${r.rival.replace(/[|`]/g, "")} | ${Math.round(r.rivalMs)} | ${Math.round(r.extkitMs)} | ${r.speedup.toFixed(1)}x |`);
    lines.push("");
  }
  if (run.devSave) {
    lines.push(
      "## dev-save",
      "",
      `Time from saving a file in a running \`extkit dev\` to its rebuilt line (${run.devSave.fixture.replace(/[|`]/g, "")}). Ceiling ${MAX_DEV_SAVE_MS} ms.`,
      "",
      "| Saved file | Median (ms) | Min (ms) | Max (ms) | In the build itself (ms) |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const [name, s] of Object.entries(run.devSave.saveToRebuilt)) {
      const internal = run.devSave.rebuildInternal?.[name]?.medianMs;
      lines.push(`| ${name.replace(/[|`]/g, "")} | ${Math.round(s.medianMs)} | ${Math.round(s.minMs)} | ${Math.round(s.maxMs)} | ${internal === undefined ? "-" : Math.round(internal)} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** One line per run, newest first. */
export function renderHistory(runs: CiRun[]): string {
  const sorted = [...runs].sort((a, b) => b.meta.date.localeCompare(a.meta.date) || b.meta.sha.localeCompare(a.meta.sha));
  const lines = [
    "# Benchmark history",
    "",
    "Scheduled runs of `bench/ci.ts` on GitHub-hosted runners. Median cold build, extkit against each tool measured in the same run. Runners differ between runs, so compare the ratios, not the milliseconds.",
    "",
    "| Date | Commit | WXT | Extension.js | Plasmo | CRXJS | vite-plugin-web-extension | Bedframe | webextension-toolbox | Case studies (median) | Gates |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const run of sorted) {
    const { found } = speedups(run);
    const cell = (rival: string) => {
      const s = found.find((x) => x.rival === rival);
      return s ? `${s.speedup.toFixed(1)}x` : "-";
    };
    const cases = found.filter((s) => s.suite === "case-studies").map((s) => s.speedup);
    const failed = evaluateGates(run).length;
    lines.push(
      `| ${run.meta.date} | \`${run.meta.sha.slice(0, 7)}\` | ${cell("WXT")} | ${cell("Extension.js")} | ${cell("Plasmo")} | ${cell("CRXJS (Vite)")} | ${cell("vite-plugin-web-extension")} | ${cell("Bedframe")} | ${cell("webextension-toolbox")} | ${cases.length ? median(cases).toFixed(1) + "x" : "-"} | ${failed ? `${failed} failed` : "passed"} |`,
    );
  }
  return lines.join("\n") + "\n";
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseSuite(v: unknown, name: string): SuitePayload | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v) || !Array.isArray(v["results"])) throw new Error(`${name}: not a benchmark result`);
  const results = v["results"].map((r): BenchSummaryRow => {
    if (!isObj(r) || typeof r["framework"] !== "string" || !isObj(r["coldMs"]) || !isNum(r["coldMs"]["median"])) {
      throw new Error(`${name}: a result row is malformed`);
    }
    return r as unknown as BenchSummaryRow;
  });
  const versions = isObj(v["versions"]) ? (Object.fromEntries(Object.entries(v["versions"]).filter(([, x]) => typeof x === "string")) as Record<string, string>) : undefined;
  return { results, versions };
}

/** Checks a run file before it is published: it comes from a job that installed third-party packages. */
export function parseRun(json: unknown): CiRun {
  if (!isObj(json) || !isObj(json["meta"])) throw new Error("run.json has no meta");
  const m = json["meta"];
  const runner = m["runner"];
  if (
    typeof m["date"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(m["date"]) ||
    typeof m["sha"] !== "string" || !/^[0-9a-f]{7,64}$/.test(m["sha"]) ||
    typeof m["bun"] !== "string" || !isNum(m["iterations"]) ||
    !isObj(runner) || typeof runner["os"] !== "string" || typeof runner["arch"] !== "string" || typeof runner["cpu"] !== "string" || !isNum(runner["cpus"])
  ) {
    throw new Error("run.json has a malformed meta");
  }
  const cs = json["caseStudies"];
  let caseStudies: CiRun["caseStudies"];
  if (cs !== undefined) {
    if (!isObj(cs) || !Array.isArray(cs["results"])) throw new Error("caseStudies: not a result");
    caseStudies = {
      results: cs["results"].map((c): CaseStudyEntry => {
        if (!isObj(c) || typeof c["id"] !== "string") throw new Error("caseStudies: an entry is malformed");
        return c as unknown as CaseStudyEntry;
      }),
    };
  }
  return {
    meta: m as unknown as RunMeta,
    compareAll: parseSuite(json["compareAll"], "compareAll"),
    frameworks: parseSuite(json["frameworks"], "frameworks"),
    toolbox: parseSuite(json["toolbox"], "toolbox"),
    caseStudies,
    devSave: parseDevSave(json["devSave"]),
  };
}

function parseDevSave(v: unknown): DevSavePayload | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v) || typeof v["fixture"] !== "string" || !isObj(v["saveToRebuilt"])) throw new Error("devSave: not a result");
  const saveToRebuilt: DevSavePayload["saveToRebuilt"] = {};
  for (const [name, s] of Object.entries(v["saveToRebuilt"])) {
    if (!isObj(s) || !isNum(s["medianMs"]) || !isNum(s["minMs"]) || !isNum(s["maxMs"])) throw new Error(`devSave: ${name} is malformed`);
    saveToRebuilt[name.slice(0, 40)] = { medianMs: s["medianMs"], minMs: s["minMs"], maxMs: s["maxMs"] };
  }
  const internal: Record<string, { medianMs: number }> = {};
  if (isObj(v["rebuildInternal"])) {
    for (const [name, s] of Object.entries(v["rebuildInternal"])) {
      if (isObj(s) && isNum(s["medianMs"])) internal[name.slice(0, 40)] = { medianMs: s["medianMs"] };
    }
  }
  return { fixture: v["fixture"].slice(0, 200), saveToRebuilt, rebuildInternal: internal };
}
