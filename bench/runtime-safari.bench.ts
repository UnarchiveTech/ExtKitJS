/**
 * Runtime cost of a built extension in real Safari: a guided, semi-manual benchmark, because Safari cannot load an
 * extension from outside (no DevTools Protocol, and enabling an extension is a manual step in Safari's settings).
 *
 *   bun run bench/runtime-safari.bench.ts prepare   build one app per candidate (xcodebuild, ad-hoc signed) and open it once
 *   bun run bench/runtime-safari.bench.ts serve     start the page that does the measuring and walks you through the steps
 *
 * Candidates are the React panel built by extkit, WXT and Plasmo (same source, see bench/fixture-ui), plus a baseline with
 * no extension enabled. One extension is enabled at a time. The page reloads itself, records what a page can see (navigation
 * timing, LCP, how long until the content script's UI is in the DOM) and posts it to this server; the first runs of each
 * candidate are discarded as warm-up. There is no CPU or service worker number: a page cannot see them.
 *
 * Do not trust its numbers. Two runs in opposite order gave the opposite ranking: whichever stage ran first was fast (10-13 ms
 * page load) and a later one slow (200-300 ms), whatever extension was on, so the cost came from the session (probably Safari
 * slowing a page that is not in front while you change settings; not confirmed), not from the extension. Use it to check
 * that an extension injects in Safari, and use the Chrome and Firefox benchmarks for timings.
 *
 * Needs Xcode (`extkit doctor` checks it). Safari: Settings > Advanced > "Show features for web developers", then
 * Develop > Allow Unsigned Extensions (Safari resets it on quit).
 */
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { convertSafariExtension, runSafariApp } from "../src/publish/safari";
import { summarizeFx, UI_SELECTOR, type FxSample } from "./runtime-firefox.bench";
import { localizeManifest } from "./runtime.bench";

const RUNS = Number(process.env.RUNTIME_ITERATIONS ?? 15);
const WARMUP = Number(process.env.RUNTIME_WARMUP ?? 2);
const PORT = Number(process.env.RUNTIME_PORT ?? 4175);
const UI_FIXTURE = join(import.meta.dir, "fixture-ui");
const PLASMO_UI_FIXTURE = join(import.meta.dir, "fixture-plasmo-ui");
const WORK = join(process.env.RUNTIME_WORK ?? join(homedir(), ".cache", "extkit-bench-safari"));

export interface SafariCandidate {
  id: string;
  label: string;
  /** Name of the Safari app, which is what the user ticks in Settings > Extensions. */
  appName?: string;
  dir?: string;
}

export function candidates(order = process.env.RUNTIME_ORDER): SafariCandidate[] {
  const all = base();
  if (!order) return all;
  // RUNTIME_ORDER="plasmo,wxt,extkit" runs the extensions in that order (the baseline stays first), to separate order effects from real ones.
  const ids = order.split(",").map((x) => x.trim());
  const picked = ids.map((id) => all.find((c) => c.id === id)).filter((c): c is SafariCandidate => !!c && c.id !== "baseline");
  return [all[0]!, ...picked];
}

function base(): SafariCandidate[] {
  return [
    { id: "baseline", label: "no extension" },
    { id: "extkit", label: "extkit (React panel)", appName: "Bench extkit", dir: join(UI_FIXTURE, "dist-extkit", "chrome-mv3") },
    { id: "wxt", label: "WXT (React panel)", appName: "Bench WXT", dir: join(UI_FIXTURE, "dist-wxt", "chrome-mv3") },
    { id: "plasmo", label: "Plasmo (React panel)", appName: "Bench Plasmo", dir: join(PLASMO_UI_FIXTURE, "build", "chrome-mv3-prod") },
  ];
}

/** What a candidate's manifest needs for Safari: local patterns, a description, and a name the app list can tell apart. */
export function safariManifest(manifest: Record<string, any>, appName: string): Record<string, any> {
  const out = localizeManifest(manifest);
  out.name = appName;
  out.description = out.description || `${appName}: runtime benchmark build.`;
  return out;
}

export interface Report {
  c: string;
  i: number;
  dcl: number;
  load: number;
  lcp?: number | null;
  uiAt?: number | null;
  roots: number;
  panel: boolean;
}

export function toSample(r: Report): FxSample {
  return {
    contentRan: r.panel,
    panelMounted: r.panel,
    domContentLoadedMs: r.dcl,
    loadEventMs: r.load,
    ...(typeof r.lcp === "number" ? { lcpMs: r.lcp } : {}),
    ...(typeof r.uiAt === "number" ? { uiAtMs: r.uiAt } : {}),
  };
}

export function isReport(x: unknown): x is Report {
  const r = x as Record<string, unknown> | null;
  return !!r && typeof r.c === "string" && typeof r.i === "number" && typeof r.dcl === "number" && typeof r.load === "number" && typeof r.roots === "number" && typeof r.panel === "boolean";
}

/** The measuring page. It reloads itself `total` times for one candidate, then sends the user on to the next step. */
export function pageHtml(opts: { id: string; i: number; total: number; label: string; appName?: string; nextId?: string; nextLabel?: string; nextAppName?: string; isBaseline: boolean }): string {
  const sel = JSON.stringify(UI_SELECTOR);
  const config = JSON.stringify(opts);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Safari runtime bench</title>
<style>body{font:16px/1.5 system-ui;margin:2rem auto;max-width:42rem;padding:0 1rem}h1{font-size:1.6rem}.warn{background:#fff3cd;padding:.75rem 1rem;border-radius:8px}.ok{background:#d1e7dd;padding:.75rem 1rem;border-radius:8px}</style>
<script>
window.__xbCfg = ${config};
window.__xbUiAt = undefined;
(() => {
  const sel = ${sel};
  const check = () => { if (window.__xbUiAt === undefined && document.querySelector(sel)) window.__xbUiAt = performance.now(); };
  new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true });
})();
</script></head><body>
<h1 id="h">Measuring: ${opts.label} (${opts.i + 1}/${opts.total})</h1>
<p id="m">Keep this tab in front and do not click anything until it moves on.</p>
${Array.from({ length: 150 }, (_, i) => `<p>Paragraph ${i}: the quick brown fox jumps over the lazy dog.</p>`).join("\n")}
<script>
addEventListener("load", () => setTimeout(async () => {
  const cfg = window.__xbCfg;
  const nav = performance.getEntriesByType("navigation")[0];
  let lcp = null;
  try { new PerformanceObserver((l) => { const e = l.getEntries().at(-1); if (e) lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); } catch {}
  await new Promise((r) => setTimeout(r, 150));
  const roots = document.querySelectorAll("#xb-root").length;
  const panel = !!document.querySelector("#xb-root aside");
  const h = document.getElementById("h"), m = document.getElementById("m");
  if (!cfg.isBaseline && cfg.i === 0 && !panel) {
    h.textContent = "The extension did not run";
    m.className = "warn";
    m.innerHTML = "In Safari: click the extension's icon in the toolbar (or Safari > Settings > Extensions), choose <b>Allow</b> for localhost, make sure only <b>${opts.appName ?? ""}</b> is ticked, then reload this page.";
    return;
  }
  if (cfg.isBaseline && panel) {
    h.textContent = "An extension is still enabled";
    m.className = "warn";
    m.textContent = "Untick every extension in Safari > Settings > Extensions, then reload this page.";
    return;
  }
  if (roots > 1) {
    h.textContent = "More than one panel on the page";
    m.className = "warn";
    m.textContent = "Another bench extension is also enabled. Untick all but ${opts.appName ?? "the one named above"}, then reload.";
    return;
  }
  await fetch("/report", { method: "POST", body: JSON.stringify({ c: cfg.id, i: cfg.i, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, lcp, uiAt: window.__xbUiAt ?? null, roots, panel }) });
  if (cfg.i + 1 < cfg.total) { location.replace("/?c=" + cfg.id + "&i=" + (cfg.i + 1)); return; }
  h.textContent = "Done with " + cfg.label;
  m.className = "ok";
  m.innerHTML = cfg.nextId
    ? 'Next: in Safari > Settings > Extensions untick <b>${opts.appName ?? "the current extension"}</b> and tick <b>${opts.nextAppName ?? ""}</b>${opts.nextAppName ? "" : " (nothing: leave all unticked)"}, then <a href="/?c=' + cfg.nextId + '&i=0">start ' + cfg.nextLabel + '</a>.'
    : "All candidates are done. You can close this tab; the results are in the terminal.";
}, 700));
</script></body></html>`;
}

async function prepare(): Promise<void> {
  const out: string[] = [];
  await rm(WORK, { recursive: true, force: true });
  await mkdir(WORK, { recursive: true });
  for (const c of candidates().filter((x) => x.dir)) {
    if (!existsSync(join(c.dir!, "manifest.json"))) throw new Error(`${c.label}: no build at ${c.dir}. Build bench/fixture-ui and bench/fixture-plasmo-ui first.`);
    const src = join(WORK, `src-${c.id}`);
    await cp(c.dir!, src, { recursive: true });
    await writeFile(join(src, "manifest.json"), JSON.stringify(safariManifest(JSON.parse(await readFile(join(src, "manifest.json"), "utf8")), c.appName!)));
    const projectLocation = join(WORK, `proj-${c.id}`);
    const converted = await convertSafariExtension({ outDir: src, appName: c.appName!, bundleIdentifier: `dev.extkit.bench.${c.id}`, projectLocation, forceRegenerate: true });
    if (!converted.ok) throw new Error(`${c.label}: ${converted.message}`);
    const run = await runSafariApp({ projectLocation });
    if (!run.ok) throw new Error(`${c.label}: ${run.message}`);
    out.push(`${c.appName}: ${run.appPath}`);
    console.log(`built and opened ${c.appName}`);
  }
  console.log("\nAll apps built. In Safari: Settings > Advanced > show features for web developers; Develop > Allow Unsigned Extensions.\nLeave every Bench extension UNTICKED for now. Then run: bun run bench/runtime-safari.bench.ts serve\n" + out.join("\n"));
}

async function serve(): Promise<void> {
  const list = candidates();
  const results = new Map<string, FxSample[]>(list.map((c) => [c.id, []]));
  let finished = false;
  const server = Bun.serve({
    port: PORT,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/report" && req.method === "POST") {
        const body = JSON.parse(await req.text());
        if (!isReport(body) || !results.has(body.c)) return new Response("bad report", { status: 400 });
        if (body.i >= WARMUP) results.get(body.c)!.push(toSample(body));
        const cand = list.find((c) => c.id === body.c)!;
        if (body.i + 1 === WARMUP + RUNS) console.log(`finished ${cand.label}`);
        if (list.every((c) => results.get(c.id)!.length >= RUNS) && !finished) {
          finished = true;
          printTable(list, results);
        }
        return new Response("ok");
      }
      const id = url.searchParams.get("c") ?? "baseline";
      const idx = Math.max(0, list.findIndex((c) => c.id === id));
      const cand = list[idx]!;
      const next = list[idx + 1];
      const i = Number(url.searchParams.get("i") ?? 0);
      return new Response(
        pageHtml({ id: cand.id, i, total: WARMUP + RUNS, label: cand.label, ...(cand.appName ? { appName: cand.appName } : {}), ...(next ? { nextId: next.id, nextLabel: next.label, ...(next.appName ? { nextAppName: next.appName } : {}) } : {}), isBaseline: cand.id === "baseline" }),
        { headers: { "content-type": "text/html", "cache-control": "no-store" } },
      );
    },
  });
  console.log(`Open http://localhost:${server.port}/ in Safari with every Bench extension unticked. The page walks you through the rest.`);
  await new Promise(() => {});
}

function printTable(list: SafariCandidate[], results: Map<string, FxSample[]>): void {
  const rows = list.map((c) => summarizeFx(c.label, results.get(c.id)!));
  const base = rows[0]!;
  for (const r of rows.slice(1)) r.deltaLoad = r.load - base.load;
  const f = (n: number | undefined) => (n === undefined ? "n/a" : n.toFixed(1));
  const sign = (n: number | undefined) => (n === undefined ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}`);
  console.log(`\nSafari, ${RUNS} runs per row after ${WARMUP} warm-up loads (medians, ms)\n`);
  console.log(["Extension", "Ran", "Page load", "Δ load", "LCP", "UI visible at"].join(" | "));
  console.log(["---", "---", "---:", "---:", "---:", "---:"].join(" | "));
  for (const r of rows) console.log([r.name, r === base ? "-" : r.injected, f(r.load), sign(r.deltaLoad), f(r.lcp), f(r.uiAt)].join(" | "));
  console.log("\n" + JSON.stringify({ rows }, null, 2));
}

if (import.meta.main) {
  const cmd = Bun.argv[2];
  if (cmd === "prepare") await prepare();
  else if (cmd === "serve") await serve();
  else console.error("Usage: bun run bench/runtime-safari.bench.ts prepare | serve");
}
void mkdtemp;
void tmpdir;
