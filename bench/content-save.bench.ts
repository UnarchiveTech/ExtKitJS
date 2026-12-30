/**
 * Saving a content script during development, in a real Chrome: how long until the open page runs the new code, and what the
 * save does to the extension around it. Every candidate gets the same project (a background script, an options page
 * with some typed text, and a content script) and the same page.
 *
 * Per save it reads:
 *  - page: milliseconds from writing the file until the open page runs the new content script;
 *  - restart: whether the extension restarted (its service worker was replaced) within three seconds, and when;
 *  - kept: whether the open options page (and the text typed in it) survived. A restart closes extension pages.
 * "Settled" is the later of page and restart: the moment the extension can be used again.
 *
 *   bun run bench:content-save [--json]       CONTENT_SAVE_SAVES=5 CONTENT_SAVE_ROUNDS=3 CONTENT_SAVE_ONLY=wxt CHROME_PATH=/path/to/chrome
 *
 * Needs `bun run build:cli`-independent source (extkit runs from `src/`) and WXT installed in `bench/fixture`.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable } from "../src";
import { startDevServer } from "../src/dev";
import { Cdp } from "./cdp";

const SAVES = Number(process.env.CONTENT_SAVE_SAVES ?? 5);
const ROUNDS = Number(process.env.CONTENT_SAVE_ROUNDS ?? 3);
const ONLY = process.env.CONTENT_SAVE_ONLY;
const JSON_OUT = Bun.argv.includes("--json");
const WXT_BIN = join(import.meta.dir, "fixture", "node_modules", ".bin", "wxt");

interface Running {
  outDir: string;
  stop(): Promise<void> | void;
}
interface Candidate {
  name: string;
  available(): boolean;
  start(dir: string): Promise<Running>;
}

const contentSource = (marker: string) =>
  `export default defineContentScript({ matches: ["http://127.0.0.1/*"], main() { document.documentElement.dataset.csv = "${marker}"; } });\n`;
const OPTIONS_HTML = `<!doctype html><html><body><input id="i"><script type="module" src="./main.ts"></script></body></html>\n`;

async function write(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

const common = (background: string) => ({
  "package.json": JSON.stringify({ name: "content-save-bench", version: "1.0.0", description: "bench", type: "module" }),
  "entrypoints/background.ts": background,
  "entrypoints/options/index.html": OPTIONS_HTML,
  "entrypoints/options/main.ts": `console.log("options");\n`,
  "entrypoints/probe.content.ts": contentSource("v0"),
});

const candidates: Candidate[] = [
  {
    name: "extkit",
    available: () => true,
    async start(dir) {
      await write(dir, {
        ...common(`console.log("background");\n`),
        "extkit.config.jsonc": JSON.stringify({ manifest: { host_permissions: ["http://127.0.0.1/*"] } }),
      });
      const dev = await startDevServer(dir, { browser: "chrome", open: false });
      return { outDir: dev.outDir, stop: () => dev.stop() };
    },
  },
  {
    name: "wxt",
    available: () => existsSync(WXT_BIN),
    async start(dir) {
      await write(dir, {
        ...common(`export default defineBackground(() => { console.log("background"); });\n`),
        "wxt.config.ts": `import { defineConfig } from "wxt";\nexport default defineConfig({ runner: { disabled: true }, manifest: { host_permissions: ["http://127.0.0.1/*"] }, dev: { server: { port: ${await freePort()} } } });\n`,
      });
      await symlink(join(import.meta.dir, "fixture", "node_modules"), join(dir, "node_modules"));
      const proc = Bun.spawn([WXT_BIN, "--browser", "chrome"], { cwd: dir, stdout: "ignore", stderr: "ignore" });
      const outDir = join(dir, ".output", "chrome-mv3-dev");
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline && !existsSync(join(outDir, "manifest.json"))) await Bun.sleep(100);
      if (!existsSync(join(outDir, "manifest.json"))) {
        proc.kill();
        throw new Error("wxt did not produce a dev build in time");
      }
      await Bun.sleep(500);
      return { outDir, stop: () => void proc.kill() };
    },
  },
];

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const port = s.port!;
  s.stop(true);
  return port;
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

interface Save {
  pageMs: number | undefined;
  restartMs: number | undefined;
  kept: boolean;
}

async function round(c: Candidate, exe: string, web: { port: number | undefined }): Promise<Save[]> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-cs-bench-"));
  const profile = await mkdtemp(join(tmpdir(), "extkit-cs-bench-profile-"));
  const port = await freePort();
  let running: Running | undefined;
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  let cdp: Cdp | undefined;
  try {
    running = await c.start(dir);
    proc = Bun.spawn(
      [exe, "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank"],
      { stdout: "ignore", stderr: "ignore" },
    );
    cdp = await Cdp.connect(port);
    const id = (await cdp.send<{ id: string }>("Extensions.loadUnpacked", { path: running.outDir })).id;
    const open = async (url: string) => {
      const { targetId } = await cdp!.send<{ targetId: string }>("Target.createTarget", { url });
      const { sessionId } = await cdp!.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
      return { targetId, sessionId };
    };
    const evalIn = async (sessionId: string, expression: string): Promise<string> =>
      String((await cdp!.send<any>("Runtime.evaluate", { expression, returnByValue: true }, sessionId).catch(() => undefined))?.result?.value ?? "");
    const workers = async () =>
      ((await cdp!.send<any>("Target.getTargets")).targetInfos as Array<{ type: string; url: string; targetId: string }>)
        .filter((t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${id}/`))
        .map((t) => t.targetId);

    const page = await open(`http://127.0.0.1:${web.port}/`);
    const manifest = (await Bun.file(join(running.outDir, "manifest.json")).json()) as { options_ui?: { page?: string }; options_page?: string };
    const optionsUrl = `chrome-extension://${id}/${manifest.options_ui?.page ?? manifest.options_page}`;
    const options = await open(optionsUrl);
    await Bun.sleep(1000);
    await evalIn(options.sessionId, `window.__alive = "yes"; (document.getElementById("i") || {}).value = "typed"; 1`);
    const marker = (n: number) => `m${n}`;
    // The first content script version has to be running before the saves are timed.
    for (let i = 0; i < 100 && (await evalIn(page.sessionId, `document.documentElement.dataset.csv ?? ""`)) !== "v0"; i++) await Bun.sleep(100);
    await Bun.sleep(1500);
    const file = join(dir, "entrypoints", "probe.content.ts");
    const saves: Save[] = [];
    for (let n = 1; n <= SAVES; n++) {
      const before = new Set(await workers());
      const t0 = performance.now();
      await writeFile(file, contentSource(marker(n)));
      let pageMs: number | undefined;
      let restartMs: number | undefined;
      while (performance.now() - t0 < 3000) {
        if (pageMs === undefined && (await evalIn(page.sessionId, `document.documentElement.dataset.csv ?? ""`)) === marker(n)) pageMs = performance.now() - t0;
        if (restartMs === undefined) {
          const now = await workers();
          if (now.some((w) => !before.has(w))) restartMs = performance.now() - t0;
        }
        await Bun.sleep(10);
      }
      const kept = (await evalIn(options.sessionId, `(window.__alive ?? "gone") + "|" + (document.getElementById("i")?.value ?? "")`)) === "yes|typed";
      saves.push({ pageMs, restartMs, kept });
      if (!kept) {
        // Put the options page back for the next save.
        const again = await open(optionsUrl);
        Object.assign(options, again);
        await Bun.sleep(1000);
        await evalIn(options.sessionId, `window.__alive = "yes"; (document.getElementById("i") || {}).value = "typed"; 1`);
      }
      await Bun.sleep(500);
    }
    return saves;
  } finally {
    cdp?.close();
    proc?.kill();
    await running?.stop();
    await Bun.sleep(200);
    await rm(dir, { recursive: true, force: true });
    await rm(profile, { recursive: true, force: true });
  }
}

const exe = findBrowserExecutable("chrome" as never);
if (!exe) throw new Error("No Chrome found; set CHROME_PATH");
const web = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<html><body>content save bench</body></html>", { headers: { "content-type": "text/html" } }) });
const results = new Map<string, Save[]>();
const active = candidates.filter((c) => (!ONLY || c.name === ONLY) && c.available());
try {
  for (let r = 0; r < ROUNDS; r++) {
    for (const c of active) {
      try {
        const saves = await round(c, exe, web);
        results.set(c.name, [...(results.get(c.name) ?? []), ...saves.slice(r === 0 && SAVES > 1 ? 1 : 0)]);
      } catch (err) {
        console.error(`${c.name}: round ${r + 1} failed: ${String(err).slice(0, 200)}`);
      }
    }
  }
} finally {
  web.stop(true);
}

const rows = [...results].map(([name, saves]) => {
  const pages = saves.map((s) => s.pageMs).filter((v): v is number => v !== undefined);
  const restarts = saves.filter((s) => s.restartMs !== undefined);
  const settled = saves.map((s) => Math.max(s.pageMs ?? 3000, s.restartMs ?? 0));
  return {
    candidate: name,
    saves: saves.length,
    pageMedianMs: pages.length ? Math.round(median(pages)) : undefined,
    pageUpdated: `${pages.length}/${saves.length}`,
    restarted: `${restarts.length}/${saves.length}`,
    restartMedianMs: restarts.length ? Math.round(median(restarts.map((s) => s.restartMs!))) : undefined,
    settledMedianMs: Math.round(median(settled)),
    extensionPageKept: `${saves.filter((s) => s.kept).length}/${saves.length}`,
  };
});
if (JSON_OUT) console.log(JSON.stringify(rows, null, 2));
else console.table(rows);
