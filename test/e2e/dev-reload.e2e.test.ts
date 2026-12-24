/**
 * Real-Chrome check for `extkit dev`. Opt-in (`bun run test:e2e`).
 *
 * Starts the dev server on a temporary project, loads its output into headless Chrome and opens a page the content
 * script matches. Then it edits source files and checks what the browser does: the open tab runs the new content
 * script. The unit tests check the messages the server sends; this
 * one checks that Chrome accepts the dev build and acts on them.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable } from "../../src";
import { startDevServer, type DevServerHandle } from "../../src/dev";
import { loadUnpackedViaCdp } from "../../src/browsers/browser";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";

const enabled = process.env.EXTKIT_E2E === "1";
const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
const run = enabled && exe ? test : test.skip;

let root = "";
let profile = "";
let proc: ReturnType<typeof Bun.spawn> | undefined;
let page: ReturnType<typeof Bun.serve> | undefined;
let dev: DevServerHandle | undefined;
let debugPort = 0;

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

const RUNTIME = join(import.meta.dir, "..", "..", "src", "runtime", "runtime");

const contentSource = (text: string) => `import { defineContentScript } from ${JSON.stringify(RUNTIME)};

export default defineContentScript({
  matches: ["http://localhost/*"],
  runAt: "document_idle",
  main() {
    document.documentElement.setAttribute("data-extkit-probe", ${JSON.stringify(text)});
  },
});
`;

const backgroundSource = (text: string) => `export default { main() { console.log(${JSON.stringify(text)}); } };\n`;

beforeAll(async () => {
  if (!enabled || !exe) return;
  root = await mkdtemp(join(tmpdir(), "extkit-e2e-dev-"));
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "dev-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ browser: "chrome", manifestVersion: 3, manifest: { name: "Dev reload probe", version: "0.1.0", description: "Probe" } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), backgroundSource("ONE"));
  await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("ONE"));
  page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html><title>t</title><p>page</p>", { headers: { "content-type": "text/html" } }) });
  profile = await mkdtemp(join(tmpdir(), "extkit-e2e-dev-profile-"));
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
  dev?.stop();
  proc?.kill();
  page?.stop(true);
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
  if (root) await rm(root, { recursive: true, force: true }).catch(() => {});
});

async function openTab(url: string) {
  const browserWs = ((await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
  const browser = await WebDriverBiDiClient.connect(browserWs, 5000);
  const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url });
  let pageWs = "";
  for (let i = 0; i < 50 && !pageWs; i++) {
    const list = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as Array<{ id: string; webSocketDebuggerUrl?: string }>;
    pageWs = list.find((t) => t.id === targetId)?.webSocketDebuggerUrl ?? "";
    if (!pageWs) await Bun.sleep(100);
  }
  const tab = await WebDriverBiDiClient.connect(pageWs, 5000);
  return {
    async probe(): Promise<string> {
      const res = await tab.send<{ result: { value?: string } }>("Runtime.evaluate", {
        expression: `document.documentElement.getAttribute("data-extkit-probe") ?? ""`,
        returnByValue: true,
      });
      return res.result.value ?? "";
    },
    close() {
      tab.close();
      browser.close();
    },
  };
}

async function waitFor(read: () => Promise<string>, want: string, ms: number): Promise<string> {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    last = await read();
    if (last === want) return last;
    await Bun.sleep(150);
  }
  return last;
}

async function waitForEvents(kind: string, count: number, ms: number): Promise<number> {
  const end = Date.now() + ms;
  let n = 0;
  while (Date.now() < end) {
    n = dev!.getTimeline().filter((e) => e.kind === kind).length;
    if (n >= count) return n;
    await Bun.sleep(150);
  }
  return n;
}

run(
  "chrome: a dev build loads, and each saved content script update reaches the open tab",
  async () => {
    dev = await startDevServer(root, { browser: "chrome", open: false });
    const loaded = await loadUnpackedViaCdp(debugPort, dev.outDir, 10_000);
    expect(loaded.loaded).toBe(true);
    expect(loaded.id).toBeTruthy();

    const tab = await openTab(`http://localhost:${page!.port}/`);
    try {
      expect(await waitFor(() => tab.probe(), "ONE", 15_000)).toBe("ONE");
      expect(await waitForEvents("sw-startup", 1, 10_000)).toBeGreaterThanOrEqual(1);

      await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("TWO"));
      expect(await waitFor(() => tab.probe(), "TWO", 20_000)).toBe("TWO");
      expect(dev.getTimeline().some((e) => e.kind === "content-injection")).toBe(true);

      // A second save is applied too, not only the first.
      await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("THREE"));
      expect(await waitFor(() => tab.probe(), "THREE", 20_000)).toBe("THREE");
    } finally {
      tab.close();
    }
  },
  90_000,
);
