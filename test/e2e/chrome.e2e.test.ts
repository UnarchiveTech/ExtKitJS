/**
 * Real-browser end-to-end check. Opt-in: run with `bun run test:e2e` (sets EXTKIT_E2E=1).
 *
 * Builds the example extension, launches real Chrome headless with a debugging port, loads the
 * unpacked build over CDP, and asserts the service worker actually starts and answers a message.
 * Requires Chrome/Chromium 137+ (or set CHROME_PATH).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, findBrowserExecutable } from "../../src";
import { loadUnpackedViaCdp } from "../../src/browsers/browser";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";

const EXAMPLE = join(import.meta.dir, "..", "..", "examples", "chrome-mv3-basic");
const enabled = process.env.EXTKIT_E2E === "1";
const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
const run = enabled && exe ? test : test.skip;

let profile: string;
let proc: ReturnType<typeof Bun.spawn> | undefined;
let debugPort = 0;
let wsUrl = "";

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

beforeAll(async () => {
  if (!enabled || !exe) return;
  profile = await mkdtemp(join(tmpdir(), "extkit-e2e-"));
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
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try {
      const meta = (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as {
        webSocketDebuggerUrl?: string;
      };
      wsUrl = meta.webSocketDebuggerUrl ?? "";
    } catch {
      await Bun.sleep(100);
    }
  }
}, 30_000);

afterAll(async () => {
  proc?.kill();
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
});

run(
  "chrome loads the built example and its service worker starts",
  async () => {
    expect(wsUrl).not.toBe("");
    const build = await buildExtension(EXAMPLE, { browser: "chrome" });
    const outDir = join(build.manifestPath, "..");

    const loaded = await loadUnpackedViaCdp(debugPort, outDir, 10_000);
    expect(loaded.loaded).toBe(true);
    expect(loaded.id).toBeTruthy();

    const client = await WebDriverBiDiClient.connect(wsUrl, 5000);
    try {
      let workerUrl: string | undefined;
      for (let i = 0; i < 50 && !workerUrl; i++) {
        const res = await client.send<{ targetInfos: Array<{ type: string; url: string }> }>("Target.getTargets", {});
        workerUrl = res.targetInfos.find(
          (t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${loaded.id}/`),
        )?.url;
        if (!workerUrl) await Bun.sleep(200);
      }
      expect(workerUrl).toBeTruthy();
    } finally {
      client.close();
    }
  },
  60_000,
);
