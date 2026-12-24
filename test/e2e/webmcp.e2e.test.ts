/**
 * Real-Chrome check of the WebMCP helpers against Chrome's own `document.modelContext` (no mocks). Opt-in
 * (`bun run test:e2e`); set CHROME_PATH to try another build, such as Chrome Canary. Page A (:4180) and page B (:4181) are different origins; B embeds A in an iframe with
 * allow="tools". A's frame registers "echo" with exposedTo [B] and "private" without it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable } from "../../src";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";

const enabled = process.env.EXTKIT_E2E === "1";
const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
const run = enabled && exe ? test : test.skip;

const A = "http://localhost:4180";
const B = "http://localhost:4181";
let profile = "";
let proc: ReturnType<typeof Bun.spawn> | undefined;
let servers: Array<ReturnType<typeof Bun.serve>> = [];
let debugPort = 0;
let browser: WebDriverBiDiClient | undefined;
const pages: WebDriverBiDiClient[] = [];

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

beforeAll(async () => {
  if (!enabled || !exe) return;
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "fixtures", "webmcp-entry.ts")], target: "browser", format: "iife" });
  const bundle = await built.outputs[0]!.text();
  const echo = `{ name: "echo", description: "Echo input", inputSchema: { type: "object", properties: { q: { type: "string" } } }, execute: (a) => ({ heard: a.q }) }`;
  const frame = `<!doctype html><script>${bundle}</script><script>wm.defineAgentTool(${echo}, { exposedTo: ["${B}"] }); wm.defineAgentTool({ name: "private", description: "p", inputSchema: { type: "object" }, execute: () => "p" });</script>`;
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
  servers = [
    Bun.serve({ port: 4180, hostname: "127.0.0.1", fetch: (req) => html(new URL(req.url).pathname === "/frame" ? frame : `<!doctype html><script>${bundle}</script>`) }),
    Bun.serve({ port: 4181, hostname: "127.0.0.1", fetch: () => html(`<!doctype html><script>${bundle}</script><iframe src="${A}/frame" allow="tools"></iframe>`) }),
  ];
  profile = await mkdtemp(join(tmpdir(), "extkit-e2e-webmcp-"));
  debugPort = await freePort();
  proc = Bun.spawn(
    [exe, "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, "--enable-experimental-web-platform-features", "--no-first-run", "--no-default-browser-check", "--no-sandbox", "--disable-gpu", "about:blank"],
    { stdout: "ignore", stderr: "ignore" },
  );
  let ws = "";
  for (let i = 0; i < 100 && !ws; i++) {
    try {
      ws = ((await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
    } catch {
      await Bun.sleep(100);
    }
  }
  browser = await WebDriverBiDiClient.connect(ws, 5000);
}, 30_000);

afterAll(async () => {
  for (const p of pages) p.close();
  browser?.close();
  proc?.kill();
  for (const s of servers) s.stop(true);
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
});

async function open(url: string): Promise<WebDriverBiDiClient> {
  const { targetId } = await browser!.send<{ targetId: string }>("Target.createTarget", { url });
  let pageWs = "";
  for (let i = 0; i < 50 && !pageWs; i++) {
    const list = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as Array<{ id: string; webSocketDebuggerUrl?: string }>;
    pageWs = list.find((t) => t.id === targetId)?.webSocketDebuggerUrl ?? "";
    if (!pageWs) await Bun.sleep(100);
  }
  const page = await WebDriverBiDiClient.connect(pageWs, 5000);
  pages.push(page);
  return page;
}

async function ev<T>(page: WebDriverBiDiClient, expression: string): Promise<T> {
  const r = await page.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string } } }>("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
  return r.result.value as T;
}

run(
  "chrome: register, list, execute and unregister through document.modelContext",
  async () => {
    const a = await open(`${A}/`);
    // Chrome 159 has only document.modelContext; Canary 162 also has window.toolManager. Both paths must work.
    expect(await ev(a, `typeof document.modelContext`)).toBe("object");
    const tool = `{ name: "echo", description: "Echo", inputSchema: { type: "object" }, execute: (x) => ({ heard: x.q }) }`;
    expect(await ev(a, `wm.defineAgentTool(${tool}).then((r) => r.registered)`)).toBe(true);
    expect(await ev(a, `wm.getAgentTools().then((t) => t.map((x) => x.name))`)).toEqual(["echo"]);
    expect(await ev(a, `wm.executeAgentTool("echo", { q: "hi" }).then((r) => r)`)).toBe('{"heard":"hi"}');
    expect(await ev(a, `wm.unregisterAgentTool("echo")`)).toBe(true);
    expect(await ev(a, `wm.getAgentTools().then((t) => t.length)`)).toBe(0);
    const ac = `(async () => { const c = new AbortController(); await wm.defineAgentTool({ name: "temp", description: "t", inputSchema: { type: "object" }, execute: () => "x" }, { signal: c.signal }); c.abort(); await new Promise((r) => setTimeout(r, 100)); return (await wm.getAgentTools()).length; })()`;
    expect(await ev(a, ac)).toBe(0);
  },
  60_000,
);

run(
  "chrome: exposedTo and fromOrigins gate which tools another origin sees and runs",
  async () => {
    const b = await open(`${B}/`);
    await Bun.sleep(2000);
    expect(await ev(b, `wm.getAgentTools().then((t) => t.map((x) => x.name))`)).toEqual([]);
    expect(await ev(b, `wm.getAgentTools({ fromOrigins: ["${A}"] }).then((t) => t.map((x) => x.name))`)).toEqual(["echo"]);
    expect(await ev(b, `wm.getAgentTools({ fromOrigins: ["http://localhost:4999"] }).then((t) => t.length)`)).toBe(0);
    expect(await ev(b, `wm.executeAgentTool("echo", { q: "x" }).then((r) => r === undefined)`)).toBe(true);
    expect(await ev(b, `wm.executeAgentTool("echo", { q: "x" }, { fromOrigins: ["${A}"] }).then((r) => r)`)).toBe('{"heard":"x"}');
    expect(await ev(b, `wm.executeAgentTool("private", {}, { fromOrigins: ["${A}"] }).then((r) => r === undefined)`)).toBe(true);
  },
  60_000,
);
