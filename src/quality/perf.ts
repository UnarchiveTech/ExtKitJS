// `extkit perf`: how long a built extension takes to start, measured in a real Chrome, and how that compares with a
// baseline build (the old WXT output, or the previous release). Each run uses a fresh browser profile.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launchExtensionBrowser } from "../browsers/browser";
import { WebDriverBiDiClient } from "../browsers/bidi";
import { resolveExtensionPageUrl } from "../testing/runner";
import type { BrowserTarget } from "../types";

export interface PerfSample {
  /** Browser ready to the extension's service worker appearing; undefined when the build has no background. */
  backgroundMs?: number | undefined;
  /** The popup (or options page) opened to its load event; undefined when the build has none. */
  pageMs?: number | undefined;
  /** Which page was timed. */
  page?: string | undefined;
}

export interface PerfSummary {
  dir: string;
  runs: number;
  backgroundMs?: number | undefined;
  pageMs?: number | undefined;
  page?: string | undefined;
}

export interface PerfComparison {
  metric: "background" | "page";
  baselineMs: number;
  actualMs: number;
  deltaMs: number;
  /** Positive: slower than the baseline. */
  deltaPercent: number;
}

export interface PerfReport {
  browser: BrowserTarget;
  runs: number;
  actual: PerfSummary;
  baseline?: PerfSummary;
  comparisons: PerfComparison[];
  notes: string[];
}

export const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function summarizeSamples(dir: string, samples: PerfSample[]): PerfSummary {
  const bg = samples.map((s) => s.backgroundMs).filter((n): n is number => typeof n === "number");
  const pg = samples.map((s) => s.pageMs).filter((n): n is number => typeof n === "number");
  const bgMedian = median(bg);
  const pgMedian = median(pg);
  const page = samples.find((s) => s.page)?.page;
  return { dir, runs: samples.length, ...(bgMedian !== undefined ? { backgroundMs: bgMedian } : {}), ...(pgMedian !== undefined ? { pageMs: pgMedian } : {}), ...(page ? { page } : {}) };
}

export function comparePerf(baseline: PerfSummary, actual: PerfSummary): PerfComparison[] {
  const out: PerfComparison[] = [];
  const add = (metric: PerfComparison["metric"], b: number | undefined, a: number | undefined) => {
    if (b === undefined || a === undefined) return;
    out.push({ metric, baselineMs: b, actualMs: a, deltaMs: a - b, deltaPercent: b === 0 ? 0 : ((a - b) / b) * 100 });
  };
  add("background", baseline.backgroundMs, actual.backgroundMs);
  add("page", baseline.pageMs, actual.pageMs);
  return out;
}

/** One cold start of `dir` in a fresh profile. */
export async function measureOnce(dir: string, browser: BrowserTarget, headed = false): Promise<PerfSample> {
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-perf-"));
  let launched: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  let client: WebDriverBiDiClient | undefined;
  try {
    const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as {
      background?: unknown;
      action?: { default_popup?: string };
      options_ui?: { page?: string };
      options_page?: string;
    };
    launched = await launchExtensionBrowser(dir, dir, browser, undefined, { profileDir, ...(headed ? {} : { headless: true }) });
    if (!launched?.debugPort || !launched.extensionId) throw new Error(`could not start ${browser} with ${dir}`);
    const ver = (await (await fetch(`http://127.0.0.1:${launched.debugPort}/json/version`)).json()) as { webSocketDebuggerUrl: string };
    client = await WebDriverBiDiClient.connect(ver.webSocketDebuggerUrl, 5000);
    const sample: PerfSample = {};

    if (manifest.background) {
      const start = performance.now();
      const deadline = start + 10_000;
      while (performance.now() < deadline) {
        const t = (await client.send("Target.getTargets")) as { targetInfos?: Array<{ type: string; url: string }> };
        if (t.targetInfos?.some((x) => x.type === "service_worker" && x.url.startsWith(`chrome-extension://${launched!.extensionId}/`))) {
          sample.backgroundMs = performance.now() - start;
          break;
        }
        await Bun.sleep(5);
      }
    }

    const kind = manifest.action?.default_popup ? "popup" : manifest.options_ui?.page || manifest.options_page ? "options" : undefined;
    if (kind) {
      const url = resolveExtensionPageUrl(kind, browser, launched.extensionId, profileDir, dir);
      await client.send("Target.createTarget", { url });
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const list = (await fetch(`http://127.0.0.1:${launched.debugPort}/json/list`).then((r) => r.json()).catch(() => [])) as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>;
        const page = list.find((t) => t.type === "page" && t.url === url);
        if (page?.webSocketDebuggerUrl) {
          const pc = await WebDriverBiDiClient.connect(page.webSocketDebuggerUrl, 3000).catch(() => undefined);
          if (pc) {
            try {
              // Navigation timing: milliseconds from the start of the navigation to the end of the load event.
              for (let i = 0; i < 40; i++) {
                const r = (await pc.send<{ result?: { value?: number } }>("Runtime.evaluate", {
                  expression: `(() => { const n = performance.getEntriesByType("navigation")[0]; return n && n.loadEventEnd > 0 ? n.loadEventEnd : null; })()`,
                  returnByValue: true,
                })) ;
                if (typeof r.result?.value === "number") {
                  sample.pageMs = r.result.value;
                  sample.page = kind;
                  break;
                }
                await Bun.sleep(25);
              }
            } finally {
              pc.close();
            }
          }
          break;
        }
        await Bun.sleep(25);
      }
    }
    return sample;
  } finally {
    client?.close();
    launched?.kill();
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function runPerf(
  dir: string,
  options: { baseline?: string | undefined; runs?: number | undefined; browser?: BrowserTarget | undefined; headed?: boolean | undefined; measure?: typeof measureOnce } = {},
): Promise<PerfReport> {
  const browser = options.browser ?? "chrome";
  const runs = Math.max(1, options.runs ?? 5);
  const measure = options.measure ?? measureOnce;
  const notes: string[] = [];
  const sampleDir = async (d: string): Promise<PerfSummary> => {
    const samples: PerfSample[] = [];
    for (let i = 0; i < runs; i++) samples.push(await measure(resolve(d), browser, options.headed ?? false));
    return summarizeSamples(resolve(d), samples);
  };
  if (browser === "firefox") notes.push("Timing runs in Chrome-family browsers only.");
  const actual = await sampleDir(dir);
  const baseline = options.baseline ? await sampleDir(options.baseline) : undefined;
  const comparisons = baseline ? comparePerf(baseline, actual) : [];
  notes.push("Times are medians of fresh-profile runs on this computer. Compare builds measured in the same session; a difference under about 10% is within the noise.");
  return { browser, runs, actual, ...(baseline ? { baseline } : {}), comparisons, notes };
}

export function formatPerfReport(report: PerfReport): string {
  const ms = (n: number | undefined) => (n === undefined ? "n/a" : `${n.toFixed(1)} ms`);
  const lines = [`ExtKit Perf (${report.browser}, median of ${report.runs} runs)`];
  lines.push(`  background start: ${ms(report.actual.backgroundMs)}`);
  lines.push(`  ${report.actual.page ?? "page"} load: ${ms(report.actual.pageMs)}`);
  for (const c of report.comparisons) {
    const sign = c.deltaMs >= 0 ? "+" : "-";
    lines.push(`  ${c.metric} against baseline: ${ms(c.baselineMs)} -> ${ms(c.actualMs)} (${sign}${Math.abs(c.deltaMs).toFixed(1)} ms, ${sign}${Math.abs(c.deltaPercent).toFixed(0)}%)`);
  }
  for (const n of report.notes) lines.push(`  ${n}`);
  return lines.join("\n");
}
