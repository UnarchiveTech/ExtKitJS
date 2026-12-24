/**
 * Runtime cost of a built extension in real Firefox, over WebDriver BiDi (the managed Firefox from `extkit install-browser firefox`).
 * The Chrome version is `runtime.bench.ts`; Firefox exposes far less over BiDi, so this one measures what a page can see:
 *  - page: navigation timing and LCP of a local page, against a no-extension baseline;
 *  - ui: milliseconds from navigation start until the content script's UI (the React panel, Plasmo's badge, or a marker
 *    attribute) is in the DOM, recorded by a MutationObserver injected before the page;
 *  - popup: time for the popup page to load in an iframe of the local page (BiDi cannot navigate to moz-extension:// URLs, so there is no first-paint number).
 * There are no CPU or service worker numbers here: BiDi has no equivalent of Chrome's `Performance.getMetrics`, and a Firefox
 * MV3 event page cannot be stopped from outside to time a cold wake.
 *
 *   bun run bench:runtime:firefox [--no-build] [--json]    RUNTIME_ITERATIONS=12 RUNTIME_WARMUP=1 RUNTIME_ONLY=regex FIREFOX_PATH=...
 *
 * Each run first makes the Firefox build of every fixture (WXT, Plasmo and extkit); `--no-build` reuses outputs already on disk
 * (extkit's build of the two fixtures that pin `outDir` is made in a temp copy, so it is not reused).
 * Content script and host patterns are rewritten to `http://localhost/*` in a copy of each build: Firefox does not support a
 * port in a match pattern, and the same rewrite is applied to every candidate.
 */
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebDriverBiDiClient } from "../src/browsers/bidi";
import { findManagedBrowser } from "../src/browsers/install";
import { median, manifestDir, localizeManifest, popupPath, type Candidate } from "./runtime.bench";
import { FIXTURE, PLASMO_FIXTURE, extkitOutDir } from "./runners";

const ITERATIONS = Number(process.env.RUNTIME_ITERATIONS ?? 12);
const WARMUP = Number(process.env.RUNTIME_WARMUP ?? 1);
const JSON_OUT = Bun.argv.includes("--json");
const DO_BUILD = !Bun.argv.includes("--no-build");

const UI_FIXTURE = join(import.meta.dir, "fixture-ui");
const PLASMO_UI_FIXTURE = join(import.meta.dir, "fixture-plasmo-ui");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

/** Selector for whatever each fixture's content script puts in the page. */
export const UI_SELECTOR = "#extkit-bench-badge, #xb-root aside, [data-xb-ran]";

export interface FxSample {
  contentRan: boolean;
  panelMounted?: boolean | undefined;
  domContentLoadedMs: number;
  loadEventMs: number;
  lcpMs?: number | undefined;
  uiAtMs?: number | undefined;
  popupLoadMs?: number | undefined;
  popupFcpMs?: number;
}

export interface FxRow {
  name: string;
  runs: number;
  injected: string;
  load: number;
  lcp?: number | undefined;
  uiAt?: number | undefined;
  popupLoad?: number | undefined;
  popupFcp?: number | undefined;
  deltaLoad?: number;
}

export function summarizeFx(name: string, samples: FxSample[]): FxRow {
  const med = (pick: (s: FxSample) => number | undefined) => {
    const v = samples.map(pick).filter((x): x is number => typeof x === "number");
    return v.length ? median(v) : undefined;
  };
  const ui = samples.some((s) => s.panelMounted !== undefined);
  return {
    name,
    runs: samples.length,
    injected: `${samples.filter((s) => s.contentRan).length}/${samples.length}${ui ? ` (ui ${samples.filter((s) => s.panelMounted).length})` : ""}`,
    load: med((s) => s.loadEventMs)!,
    lcp: med((s) => s.lcpMs),
    uiAt: med((s) => s.uiAtMs),
    popupLoad: med((s) => s.popupLoadMs),
    popupFcp: med((s) => s.popupFcpMs),
  };
}

/** A manifest Firefox will install: a stable add-on id (needed to know the popup's moz-extension URL) and local patterns. */
export function firefoxManifest(manifest: Record<string, any>, id: string): Record<string, any> {
  const out = localizeManifest(manifest);
  out.browser_specific_settings = { ...out.browser_specific_settings, gecko: { ...out.browser_specific_settings?.gecko, id } };
  // BiDi cannot navigate to a moz-extension:// URL, so the popup is loaded in an iframe of the local page. That needs it
  // to be web accessible there.
  const war = { resources: ["*"], matches: ["http://localhost/*"] };
  out.web_accessible_resources = [...(Array.isArray(out.web_accessible_resources) ? out.web_accessible_resources : []), war];
  return out;
}

/** `user.js` lines: quiet the browser and pin the add-on's internal UUID, so `moz-extension://<uuid>/…` can be opened. */
export function userPrefs(id: string, uuid: string): string {
  const prefs: Record<string, unknown> = {
    "extensions.webextensions.uuids": JSON.stringify({ [id]: uuid }),
    "browser.shell.checkDefaultBrowser": false,
    "browser.startup.homepage_override.mstone": "ignore",
    "datareporting.policy.dataSubmissionEnabled": false,
    "toolkit.telemetry.reportingpolicy.firstRun": false,
    "app.update.auto": false,
    "app.update.enabled": false,
    "network.captive-portal-service.enabled": false,
    "browser.aboutwelcome.enabled": false,
  };
  return Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n") + "\n";
}

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const port = s.port!;
  s.stop(true);
  return port;
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Runtime bench</title>
<style>body{font:16px/1.5 system-ui;margin:2rem auto;max-width:48rem}h1{font-size:2.5rem}</style></head><body>
<h1>Runtime bench page</h1>
${Array.from({ length: 150 }, (_, i) => `<p>Paragraph ${i}: the quick brown fox jumps over the lazy dog.</p>`).join("\n")}
</body></html>`;

/** Installed before the page runs: records when the content script's UI first shows up, on the page's own clock. */
const UI_WATCHER = `() => {
  const sel = ${JSON.stringify(UI_SELECTOR)};
  const check = () => { if (window.__xbUiAt === undefined && document.querySelector(sel)) window.__xbUiAt = performance.now(); };
  new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true });
  check();
}`;

type Evaluated<T> = { type: "success"; result: { type: string; value?: unknown } } | { type: "exception"; exceptionDetails: { text: string } };

async function ev<T>(bidi: WebDriverBiDiClient, context: string, expression: string): Promise<T> {
  const r = await bidi.send<Evaluated<T>>("script.evaluate", { expression, target: { context }, awaitPromise: true, resultOwnership: "none" }, 20_000);
  if (r.type === "exception") throw new Error(r.exceptionDetails.text);
  return deserialize(r.result) as T;
}

/** BiDi returns remote values (`{type:"object", value:[[k, v], …]}`); turn them back into plain JS. */
export function deserialize(v: any): unknown {
  if (v === null || v === undefined) return v;
  switch (v.type) {
    case "undefined":
    case "null":
      return undefined;
    case "string":
    case "number":
    case "boolean":
      return v.value;
    case "array":
      return (v.value ?? []).map(deserialize);
    case "object":
      return Object.fromEntries((v.value ?? []).map(([k, val]: [any, any]) => [typeof k === "string" ? k : deserialize(k), deserialize(val)]));
    default:
      return v.value;
  }
}

async function sampleOnce(exe: string, pageUrl: string, ext?: { dir: string; manifest: Record<string, any>; id: string }, expectPanel = false): Promise<FxSample> {
  const profile = await mkdtemp(join(tmpdir(), "extkit-rtff-"));
  const uuid = crypto.randomUUID();
  await writeFile(join(profile, "user.js"), userPrefs(ext?.id ?? "none@extkit.test", uuid));
  const port = await freePort();
  const proc = Bun.spawn([exe, "-profile", profile, "-no-remote", "-new-instance", "--headless", "--remote-debugging-port", String(port), "about:blank"], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env, MOZ_HEADLESS: "1" },
  });
  let bidi: WebDriverBiDiClient | undefined;
  try {
    const deadline = Date.now() + 30_000;
    while (!bidi && Date.now() < deadline) {
      try {
        bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${port}/session`, 1000);
      } catch {
        await Bun.sleep(150);
      }
    }
    if (!bidi) throw new Error("Firefox did not expose WebDriver BiDi in time");
    await bidi.newSession();
    if (ext) await bidi.installExtension({ type: "path", value: ext.dir });

    const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
    await bidi.send("script.addPreloadScript", { functionDeclaration: UI_WATCHER });
    await bidi.browsingContextNavigate(context, pageUrl, "complete");
    await Bun.sleep(500); // document_idle scripts run after load
    const page = await ev<{ dcl: number; load: number; lcp?: number | undefined; uiAt?: number | undefined; ran: boolean; panel: boolean }>(
      bidi,
      context,
      `new Promise((resolve) => {
        const n = performance.getEntriesByType("navigation")[0];
        let lcp;
        try { new PerformanceObserver((l) => { const e = l.getEntries().at(-1); if (e) lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); } catch {}
        setTimeout(() => resolve({ dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, lcp, uiAt: window.__xbUiAt, ran: !!document.querySelector(${JSON.stringify(UI_SELECTOR)}), panel: !!document.querySelector("#xb-root aside") }), 150);
      })`,
    );
    const sample: FxSample = {
      contentRan: page.ran,
      panelMounted: expectPanel ? page.panel : undefined,
      domContentLoadedMs: page.dcl,
      loadEventMs: page.load,
      lcpMs: page.lcp,
      uiAtMs: page.uiAt,
    };

    const popup = ext ? popupPath(ext.manifest) : undefined;
    if (ext && popup) {
      // Time from creating the iframe to its load event: parse, scripts and render of the popup page.
      sample.popupLoadMs = await ev<number | undefined>(
        bidi,
        context,
        `new Promise((resolve) => {
          const frame = document.createElement("iframe");
          const t = performance.now();
          frame.onload = () => resolve(performance.now() - t);
          frame.onerror = () => resolve(undefined);
          frame.src = ${JSON.stringify(`moz-extension://${uuid}/${popup}`)};
          document.body.append(frame);
          setTimeout(() => resolve(undefined), 8000);
        })`,
      );
    }
    return sample;
  } finally {
    bidi?.close();
    proc.kill();
    await proc.exited;
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

async function run(cmd: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}:\n${out}\n${err}`);
}

/** extkit's own firefox build of a fixture that pins `outDir` is made in a copy, so the chrome output is left alone. */
async function extkitFirefoxCopy(fixture: string, scratch: string): Promise<string> {
  const copy = join(scratch, `ext-${fixture.split("/").pop()}`);
  await cp(fixture, copy, {
    recursive: true,
    filter: (src) => !/\/(node_modules|dist|dist-wxt|dist-extkit|build|\.wxt|\.plasmo|\.extkit|\.output)(\/|$)/.test(src.slice(fixture.length)),
  });
  if (existsSync(join(fixture, "node_modules"))) await symlink(join(fixture, "node_modules"), join(copy, "node_modules"));
  const config = join(copy, "extkit.config.jsonc");
  if (existsSync(config)) await writeFile(config, (await readFile(config, "utf8")).replace(/"outDir"\s*:\s*"[^"]*"/, '"outDir": "out/firefox-mv3"'));
  await run(["bun", "run", CLI, "build", copy, "-b", "firefox"], copy);
  return join(copy, existsSync(config) ? "out/firefox-mv3" : "dist/firefox-mv3");
}

async function buildFirefoxOutputs(scratch: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of [FIXTURE, UI_FIXTURE]) {
    await run([join(f, "node_modules", ".bin", "wxt"), "build", "-b", "firefox", "--mv3"], f);
    out[`wxt:${f}`] = join(f, "dist-wxt", "firefox-mv3");
    out[`extkit:${f}`] = await extkitFirefoxCopy(f, scratch);
  }
  for (const f of [PLASMO_FIXTURE, PLASMO_UI_FIXTURE]) {
    await run(["node", join(f, "node_modules", "plasmo", "bin", "index.mjs"), "build", "--target=firefox-mv3"], f);
    out[`plasmo:${f}`] = join(f, "build", "firefox-mv3-prod");
    await run(["bun", "run", CLI, "build", f, "-b", "firefox"], f);
    out[`extkit:${f}`] = join(f, "dist", "firefox-mv3");
  }
  return out;
}

export function firefoxCandidates(built: Record<string, string>): Candidate[] {
  const pick = (name: string, key: string, panel = false): Candidate => ({ name, dir: built[key] ? manifestDir(built[key]!) : undefined, panel });
  return [
    { name: "no extension (baseline)" },
    pick("extkit (WXT fixture)", `extkit:${FIXTURE}`),
    pick("WXT", `wxt:${FIXTURE}`),
    pick("extkit (Plasmo fixture)", `extkit:${PLASMO_FIXTURE}`),
    pick("Plasmo", `plasmo:${PLASMO_FIXTURE}`),
    pick("extkit (React panel)", `extkit:${UI_FIXTURE}`, true),
    pick("WXT (React panel)", `wxt:${UI_FIXTURE}`, true),
    pick("extkit (Plasmo React panel)", `extkit:${PLASMO_UI_FIXTURE}`, true),
    pick("Plasmo (React panel)", `plasmo:${PLASMO_UI_FIXTURE}`, true),
  ];
}

/** Where each framework's Firefox build lands when `--build` was not given. */
function existingOutputs(): Record<string, string> {
  const scratchless = (f: string) => join(f, "dist-extkit", "firefox-mv3");
  return {
    [`wxt:${FIXTURE}`]: join(FIXTURE, "dist-wxt", "firefox-mv3"),
    [`wxt:${UI_FIXTURE}`]: join(UI_FIXTURE, "dist-wxt", "firefox-mv3"),
    [`extkit:${FIXTURE}`]: scratchless(FIXTURE),
    [`extkit:${UI_FIXTURE}`]: scratchless(UI_FIXTURE),
    [`plasmo:${PLASMO_FIXTURE}`]: join(PLASMO_FIXTURE, "build", "firefox-mv3-prod"),
    [`plasmo:${PLASMO_UI_FIXTURE}`]: join(PLASMO_UI_FIXTURE, "build", "firefox-mv3-prod"),
    [`extkit:${PLASMO_FIXTURE}`]: join(PLASMO_FIXTURE, "dist", "firefox-mv3"),
    [`extkit:${PLASMO_UI_FIXTURE}`]: join(PLASMO_UI_FIXTURE, "dist", "firefox-mv3"),
  };
}

async function main() {
  const exe = process.env.FIREFOX_PATH ?? findManagedBrowser("gecko")?.executable;
  if (!exe) throw new Error("No managed Firefox. Run `extkit install-browser firefox` or set FIREFOX_PATH.");
  void extkitOutDir; // the chrome helper is not used here; kept so both benches share the import style

  const scratch = await mkdtemp(join(tmpdir(), "extkit-rtff-ext-"));
  const built = DO_BUILD ? await buildFirefoxOutputs(scratch) : existingOutputs();
  const only = process.env.RUNTIME_ONLY ? new RegExp(process.env.RUNTIME_ONLY, "i") : undefined;
  const all = firefoxCandidates(built).filter((c) => !only || c.name === "no extension (baseline)" || only.test(c.name));
  for (const c of all) if (c.name !== "no extension (baseline)" && !c.dir) console.error(`Skipping ${c.name}: no Firefox build found. Run without --no-build.`);
  const active = all.filter((c) => c.name === "no extension (baseline)" || c.dir);

  const html = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(PAGE_HTML, { headers: { "content-type": "text/html" } }) });
  const pageUrl = `http://localhost:${html.port}/`;
  const prepared = new Map<string, { dir: string; manifest: Record<string, any>; id: string } | undefined>();
  for (const c of active) {
    if (!c.dir) {
      prepared.set(c.name, undefined);
      continue;
    }
    const dir = join(scratch, `p-${prepared.size}`);
    await cp(c.dir, dir, { recursive: true });
    const id = `bench-${prepared.size}@extkit.test`;
    const manifest = firefoxManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), id);
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    prepared.set(c.name, { dir, manifest, id });
  }
  const samples = new Map<string, FxSample[]>(active.map((c) => [c.name, []]));
  let version = "";
  try {
    for (let round = 0; round < WARMUP + ITERATIONS; round++) {
      const offset = round % active.length;
      for (const c of [...active.slice(offset), ...active.slice(0, offset)]) {
        const s = await sampleOnce(exe, pageUrl, prepared.get(c.name), c.panel);
        if (round >= WARMUP) samples.get(c.name)!.push(s);
      }
      if (!JSON_OUT) process.stderr.write(round < WARMUP ? "w" : ".");
    }
    version = findManagedBrowser("gecko")?.version ?? "";
  } finally {
    html.stop(true);
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }

  const rows = active.map((c) => summarizeFx(c.name, samples.get(c.name)!));
  const base = rows[0]!;
  for (const r of rows.slice(1)) r.deltaLoad = r.load - base.load;
  if (JSON_OUT) {
    console.log(JSON.stringify({ browser: `Firefox ${version}`, iterations: ITERATIONS, warmup: WARMUP, rows }, null, 2));
    return;
  }
  const f = (n: number | undefined) => (n === undefined ? "n/a" : n.toFixed(1));
  const sign = (n: number | undefined) => (n === undefined ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}`);
  console.log(`\n\nFirefox ${version}, ${ITERATIONS} runs per row (medians, ms), Ran = runs where the content script's UI was in the page (ui = the React panel rendered)\n`);
  console.log(["Extension", "Ran", "Page load", "Δ load", "LCP", "UI visible at", "Popup load (iframe)"].join(" | "));
  console.log(["---", "---", "---:", "---:", "---:", "---:", "---:"].join(" | "));
  for (const r of rows) console.log([r.name, r === base ? "-" : r.injected, f(r.load), sign(r.deltaLoad), f(r.lcp), f(r.uiAt), f(r.popupLoad)].join(" | "));
}

if (import.meta.main) await main();
