/**
 * Real-Chrome check for createShadowRootUi's constructed-stylesheet path. Opt-in (`bun run test:e2e`).
 * Serves examples/shadow-css-csp/serve.ts, loads the probe extension, and reads what the probe wrote on a page without
 * a CSP and on a page whose CSP is `style-src 'none'`.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, findBrowserExecutable } from "../../src";
import { loadUnpackedViaCdp } from "../../src/browsers/browser";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";
import { handle } from "../../examples/shadow-css-csp/serve";

const EXAMPLE = join(import.meta.dir, "..", "..", "examples", "shadow-css-csp");
const enabled = process.env.EXTKIT_E2E === "1";
const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
const run = enabled && exe ? test : test.skip;

let profile = "";
let proc: ReturnType<typeof Bun.spawn> | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let debugPort = 0;

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

beforeAll(async () => {
  if (!enabled || !exe) return;
  server = Bun.serve({ port: 4173, hostname: "127.0.0.1", fetch: handle });
  profile = await mkdtemp(join(tmpdir(), "extkit-e2e-shadow-"));
  debugPort = await freePort();
  proc = Bun.spawn(
    [
      exe,
      "--headless=new",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${debugPort}`,
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      "--disable-gpu",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
}, 30_000);

afterAll(async () => {
  proc?.kill();
  server?.stop(true);
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
});

async function probeText(url: string): Promise<string> {
  const browserWs = ((await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  }).webSocketDebuggerUrl;
  const browser = await WebDriverBiDiClient.connect(browserWs, 5000);
  try {
    const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url });
    let pageWs = "";
    for (let i = 0; i < 50 && !pageWs; i++) {
      const list = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as Array<{
        id: string;
        webSocketDebuggerUrl?: string;
      }>;
      pageWs = list.find((t) => t.id === targetId)?.webSocketDebuggerUrl ?? "";
      if (!pageWs) await Bun.sleep(100);
    }
    const page = await WebDriverBiDiClient.connect(pageWs, 5000);
    try {
      for (let i = 0; i < 60; i++) {
        const res = await page.send<{ result: { value?: string } }>("Runtime.evaluate", {
          expression: `document.querySelector("shadow-css-probe")?.shadowRoot?.querySelector(".probe")?.textContent ?? ""`,
          returnByValue: true,
        });
        if (res.result.value) return res.result.value;
        await Bun.sleep(200);
      }
      return "";
    } finally {
      page.close();
    }
  } finally {
    browser.close();
  }
}

run(
  "chrome: the probe's Shadow DOM CSS is applied as an adopted stylesheet, with and without a strict page CSP",
  async () => {
    const build = await buildExtension(EXAMPLE, { browser: "chrome" });
    const loaded = await loadUnpackedViaCdp(debugPort, join(build.manifestPath, ".."), 10_000);
    expect(loaded.loaded).toBe(true);

    expect(await probeText("http://localhost:4173/")).toBe("STYLED | mode: adoptedStyleSheets");
    expect(await probeText("http://localhost:4173/strict")).toBe("STYLED | mode: adoptedStyleSheets");
  },
  90_000,
);
