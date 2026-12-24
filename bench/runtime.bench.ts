/**
 * Runtime cost of a built extension in real Chrome: what the user feels, not what the build tool spends.
 *
 * Per sample a fresh Chrome profile is launched (headless, over the DevTools Protocol), the extension is loaded, and:
 *  - page: a local page is loaded with the extension's content script injected. Navigation timing, LCP and main-thread
 *    time (Performance.getMetrics) are read, then compared with a baseline run that has no extension at all;
 *  - popup: the popup page is loaded and time to load and first contentful paint are read;
 *  - wake: the service worker is stopped, then a message is sent, and the time until it answers is read (cold start).
 * Candidates are sampled round-robin, with warm-up rounds discarded, and reported as medians.
 *
 * Needs the outputs of `bun run bench:all` (and `bun run build:cli` for extkit). Content script and host patterns are
 * rewritten to `http://localhost/*` in a copy of each build, the same for every candidate.
 *
 *   bun run bench:runtime [--json]       RUNTIME_ITERATIONS=15 RUNTIME_WARMUP=1 RUNTIME_ONLY="React panel" CHROME_PATH=/path/to/chrome
 */
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable } from "../src";
import { Cdp } from "./cdp";
import { FIXTURE, PLASMO_FIXTURE, extkitOutDir } from "./runners";

const UI_FIXTURE = join(import.meta.dir, "fixture-ui");
const PLASMO_UI_FIXTURE = join(import.meta.dir, "fixture-plasmo-ui");

const ITERATIONS = Number(process.env.RUNTIME_ITERATIONS ?? 10);
const WARMUP = Number(process.env.RUNTIME_WARMUP ?? 1);
const JSON_OUT = Bun.argv.includes("--json");

export interface Candidate {
  name: string;
  dir?: string | undefined;
  /** The content script mounts the React panel from `fixture-ui`; a run only counts if `#xb-root` got rendered. */
  panel?: boolean;
}

export interface Sample {
  loadMs?: number | undefined;
  contentRan: boolean;
  panelMounted?: boolean | undefined;
  domContentLoadedMs: number;
  loadEventMs: number;
  lcpMs?: number | undefined;
  taskMs: number;
  scriptMs: number;
  layoutMs: number;
  styleMs: number;
  heapKb: number;
  popupLoadMs?: number | undefined;
  popupFcpMs?: number | undefined;
  wakeMs?: number;
}

/** The folder that holds `manifest.json`, whether the build dir is the output dir or its `chrome-mv3` child. */
export function manifestDir(outDir: string): string | undefined {
  for (const dir of [outDir, join(outDir, "chrome-mv3")]) if (existsSync(join(dir, "manifest.json"))) return dir;
  return undefined;
}

export function defaultCandidates(): Candidate[] {
  const pick = (name: string, dir: string, panel = false): Candidate => ({ name, dir: manifestDir(dir), panel });
  return [
    { name: "no extension (baseline)" },
    pick("extkit (WXT fixture)", extkitOutDir(FIXTURE)),
    pick("WXT", join(FIXTURE, "dist-wxt")),
    pick("extkit (Plasmo fixture)", extkitOutDir(PLASMO_FIXTURE)),
    pick("Plasmo", join(PLASMO_FIXTURE, "build", "chrome-mv3-prod")),
    // The same React panel (300-row list, ~220 KB of script) built by each tool.
    pick("extkit (React panel)", extkitOutDir(UI_FIXTURE), true),
    pick("WXT (React panel)", join(UI_FIXTURE, "dist-wxt"), true),
    pick("extkit (Plasmo React panel)", extkitOutDir(PLASMO_UI_FIXTURE), true),
    pick("Plasmo (React panel)", join(PLASMO_UI_FIXTURE, "build", "chrome-mv3-prod"), true),
  ];
}

/** `RUNTIME_EXTRA="name=dir,other=dir2"`: extra unpacked extensions to compare. A name ending in `:panel` expects the React panel. */
export function extraCandidates(spec: string | undefined): Candidate[] {
  if (!spec) return [];
  return spec.split(",").filter(Boolean).map((entry) => {
    const at = entry.indexOf("=");
    const raw = at < 0 ? entry : entry.slice(0, at);
    const panel = raw.endsWith(":panel");
    return { name: panel ? raw.slice(0, -":panel".length) : raw, dir: manifestDir(at < 0 ? raw : entry.slice(at + 1)), panel };
  });
}

/** Point every content script and host permission at the local page, so all candidates run on the same one. */
export function localizeManifest(manifest: Record<string, any>): Record<string, any> {
  const local = ["http://localhost/*"];
  const out = structuredClone(manifest);
  for (const cs of out.content_scripts ?? []) cs.matches = local;
  if (Array.isArray(out.host_permissions)) out.host_permissions = local;
  if (Array.isArray(out.permissions)) out.permissions = out.permissions.filter((p: string) => !/^[a-z-]+:\/\//.test(p));
  return out;
}

export function popupPath(manifest: Record<string, any>): string | undefined {
  return manifest.action?.default_popup ?? manifest.browser_action?.default_popup;
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Runtime bench</title>
<style>body{font:16px/1.5 system-ui;margin:2rem auto;max-width:48rem}h1{font-size:2.5rem}</style></head><body>
<h1>Runtime bench page</h1>
${Array.from({ length: 150 }, (_, i) => `<p>Paragraph ${i}: the quick brown fox jumps over the lazy dog.</p>`).join("\n")}
</body></html>`;

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const port = s.port!;
  s.stop(true);
  return port;
}

async function prepare(c: Candidate, scratch: string): Promise<{ dir: string; manifest: Record<string, any> } | undefined> {
  if (!c.dir) return undefined;
  const dir = join(scratch, c.name.replace(/[^a-z0-9]+/gi, "-"));
  await cp(c.dir, dir, { recursive: true });
  const manifest = localizeManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  return { dir, manifest };
}

let browserVersion = "";

async function sampleOnce(exe: string, pageUrl: string, ext?: { dir: string; manifest: Record<string, any> }, expectPanel = false): Promise<Sample> {
  const profile = await mkdtemp(join(tmpdir(), "extkit-rt-"));
  const port = await freePort();
  const proc = Bun.spawn(
    [exe, "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--no-sandbox", "--disable-gpu", "about:blank"],
    { stdout: "ignore", stderr: "ignore" },
  );
  let cdp: Cdp | undefined;
  try {
    cdp = await Cdp.connect(port);
    if (!browserVersion) browserVersion = (await cdp.send<{ product: string }>("Browser.getVersion")).product;
    let id: string | undefined;
    let loadMs: number | undefined;
    if (ext) {
      const t0 = performance.now();
      id = (await cdp.send<{ id: string }>("Extensions.loadUnpacked", { path: ext.dir })).id;
      loadMs = performance.now() - t0;
    }

    // Page with the content script.
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const sid = await cdp.attach(targetId);
    // A content script ran if the page got an execution context owned by the extension (its isolated world).
    let injected = false;
    cdp.on((e) => {
      if (e.sessionId === sid && e.method === "Runtime.executionContextCreated" && String(e.params.context?.origin).startsWith("chrome-extension://")) {
        injected = true;
      }
    });
    await Promise.all(["Page.enable", "Runtime.enable", "Performance.enable"].map((m) => cdp!.send(m, {}, sid)));
    const loaded = cdp.waitFor((e) => e.sessionId === sid && e.method === "Page.loadEventFired", 20_000);
    await cdp.send("Page.navigate", { url: pageUrl }, sid);
    await loaded;
    await Bun.sleep(400); // document_idle scripts run after load
    const nav = await cdp.evaluate<{ dcl: number; load: number; lcp?: number | undefined }>(
      sid,
      `new Promise((resolve) => {
        const n = performance.getEntriesByType("navigation")[0];
        let lcp;
        try { new PerformanceObserver((l) => { const e = l.getEntries().at(-1); if (e) lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); } catch {}
        setTimeout(() => resolve({ dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, lcp }), 150);
      })`,
    );
    const metrics = Object.fromEntries(
      (await cdp.send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics", {}, sid)).metrics.map((m) => [m.name, m.value]),
    );

    const panelMounted = expectPanel ? await cdp.evaluate<boolean>(sid, `!!document.querySelector("#xb-root aside")`) : undefined;
    const sample: Sample = {
      loadMs,
      contentRan: injected,
      panelMounted,
      domContentLoadedMs: nav.dcl,
      loadEventMs: nav.load,
      lcpMs: nav.lcp,
      taskMs: (metrics.TaskDuration ?? 0) * 1000,
      scriptMs: (metrics.ScriptDuration ?? 0) * 1000,
      layoutMs: (metrics.LayoutDuration ?? 0) * 1000,
      styleMs: (metrics.RecalcStyleDuration ?? 0) * 1000,
      heapKb: (metrics.JSHeapUsedSize ?? 0) / 1024,
    };

    // Popup and service worker wake.
    const popup = ext && id ? popupPath(ext.manifest) : undefined;
    if (ext && id && popup) {
      const popupTarget = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
      const psid = await cdp.attach(popupTarget.targetId);
      await cdp.send("Page.enable", {}, psid);
      const popupLoaded = cdp.waitFor((e) => e.sessionId === psid && e.method === "Page.loadEventFired", 20_000);
      await cdp.send("Page.navigate", { url: `chrome-extension://${id}/${popup}` }, psid);
      await popupLoaded;
      const p = await cdp.evaluate<{ load: number; fcp?: number }>(
        psid,
        `new Promise((resolve) => setTimeout(() => resolve({
          load: performance.getEntriesByType("navigation")[0].loadEventEnd,
          fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
        }), 250))`,
      );
      sample.popupLoadMs = p.load;
      sample.popupFcpMs = p.fcp;

      // Stop the extension's service worker, wait until it is gone, then time a message that wakes it.
      await cdp.send("ServiceWorker.enable", {}, psid);
      await cdp.send("ServiceWorker.stopAllWorkers", {}, psid);
      const gone = async () => {
        const { targetInfos } = await cdp!.send<{ targetInfos: { type: string; url: string }[] }>("Target.getTargets");
        return !targetInfos.some((t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${id}/`));
      };
      for (let i = 0; i < 50 && !(await gone()); i++) await Bun.sleep(50);
      sample.wakeMs = await cdp.evaluate<number>(
        psid,
        `new Promise((resolve) => { const t = performance.now(); chrome.runtime.sendMessage({ type: "extkit-bench-ping" }, () => { void chrome.runtime.lastError; resolve(performance.now() - t); }); })`,
      );
    }
    return sample;
  } finally {
    cdp?.close();
    proc.kill();
    await proc.exited;
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

const round = (n: number | undefined, digits = 1) => (n === undefined || Number.isNaN(n) ? undefined : Math.round(n * 10 ** digits) / 10 ** digits);

export interface Row {
  name: string;
  runs: number;
  injected: string;
  load: number;
  lcp?: number | undefined;
  task: number;
  script: number;
  heapKb: number;
  popupLoad?: number | undefined;
  popupFcp?: number | undefined;
  wake?: number | undefined;
  contentKb?: number | undefined;
  deltaLoad?: number;
  deltaTask?: number;
}

export function summarize(name: string, samples: Sample[], contentKb?: number): Row {
  const med = (pick: (s: Sample) => number | undefined) => {
    const v = samples.map(pick).filter((x): x is number => typeof x === "number");
    return v.length ? median(v) : undefined;
  };
  return {
    name,
    runs: samples.length,
    injected: `${samples.filter((s) => s.contentRan).length}/${samples.length}${
      samples.some((s) => s.panelMounted !== undefined) ? ` (ui ${samples.filter((s) => s.panelMounted).length})` : ""
    }`,
    load: med((s) => s.loadEventMs)!,
    lcp: med((s) => s.lcpMs),
    task: med((s) => s.taskMs)!,
    script: med((s) => s.scriptMs)!,
    heapKb: med((s) => s.heapKb)!,
    popupLoad: med((s) => s.popupLoadMs),
    popupFcp: med((s) => s.popupFcpMs),
    wake: med((s) => s.wakeMs),
    contentKb,
  };
}

async function contentScriptKb(dir: string, manifest: Record<string, any>): Promise<number> {
  let bytes = 0;
  for (const cs of manifest.content_scripts ?? []) {
    for (const f of [...(cs.js ?? []), ...(cs.css ?? [])]) bytes += (await stat(join(dir, f)).catch(() => ({ size: 0 }))).size;
  }
  return bytes / 1024;
}

async function main() {
  const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
  if (!exe) throw new Error("No Chrome found. Set CHROME_PATH.");
  const only = process.env.RUNTIME_ONLY ? new RegExp(process.env.RUNTIME_ONLY, "i") : undefined;
  const candidates = [...defaultCandidates(), ...extraCandidates(process.env.RUNTIME_EXTRA)].filter(
    (c) => !only || c.name === "no extension (baseline)" || only.test(c.name),
  );
  const missing = candidates.filter((c) => c.name !== "no extension (baseline)" && !c.dir);
  for (const c of missing) console.error(`Skipping ${c.name}: no build found. Run \`bun run build:cli && bun run bench:all\` first.`);

  const scratch = await mkdtemp(join(tmpdir(), "extkit-rt-ext-"));
  const html = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(PAGE_HTML, { headers: { "content-type": "text/html" } }) });
  const pageUrl = `http://localhost:${html.port}/`;
  const active = candidates.filter((c) => c.name === "no extension (baseline)" || c.dir);
  const prepared = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  for (const c of active) prepared.set(c.name, await prepare(c, scratch));
  const samples = new Map<string, Sample[]>(active.map((c) => [c.name, []]));

  try {
    for (let round = 0; round < WARMUP + ITERATIONS; round++) {
      // Rotate the starting candidate each round, so none is always sampled first or last (machine state drifts).
      const offset = round % active.length;
      for (const c of [...active.slice(offset), ...active.slice(0, offset)]) {
        const s = await sampleOnce(exe, pageUrl, prepared.get(c.name), c.panel);
        if (round >= WARMUP) samples.get(c.name)!.push(s);
      }
      if (!JSON_OUT) process.stderr.write(round < WARMUP ? "w" : ".");
    }
  } finally {
    html.stop(true);
  }

  const rows: Row[] = [];
  for (const c of active) {
    const p = prepared.get(c.name);
    rows.push(summarize(c.name, samples.get(c.name)!, p ? await contentScriptKb(p.dir, p.manifest) : undefined));
  }
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
  const base = rows[0]!;
  for (const r of rows.slice(1)) {
    r.deltaLoad = r.load - base.load;
    r.deltaTask = r.task - base.task;
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({ browser: browserVersion, chrome: exe, iterations: ITERATIONS, warmup: WARMUP, rows }, null, 2));
    return;
  }
  const f = (n: number | undefined, d = 1) => (n === undefined ? "n/a" : round(n, d)!.toFixed(d));
  const sign = (n: number | undefined) => (n === undefined ? "n/a" : `${n >= 0 ? "+" : ""}${f(n)}`);
  console.log(`\n\n${browserVersion}, ${ITERATIONS} runs per row (medians, ms unless noted), Ran = runs where the content script got an execution context in the page (ui = the React panel also rendered)\n`);
  console.log(["Extension", "Ran", "Page load", "Δ load", "Main thread", "Δ main", "Script", "Popup load", "Popup FCP", "SW wake", "CS KB"].join(" | "));
  console.log(["---", "---", "---:", "---:", "---:", "---:", "---:", "---:", "---:", "---:", "---:"].join(" | "));
  for (const r of rows) {
    console.log([r.name, r.contentKb === undefined ? "-" : r.injected, f(r.load), sign(r.deltaLoad), f(r.task), sign(r.deltaTask), f(r.script), f(r.popupLoad), f(r.popupFcp), f(r.wake), r.contentKb === undefined ? "-" : f(r.contentKb)].join(" | "));
  }
}

if (import.meta.main) await main();
