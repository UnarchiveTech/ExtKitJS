/**
 * Real-Chrome check for `extkit dev` when extkit starts the browser itself (what `bun run dev` does). Opt-in
 * (`bun run test:e2e`).
 *
 * dev-reload.e2e.test.ts loads the extension into a Chrome the test started, so it never exercises the part of dev that
 * reloads the extension over DevTools. This one lets dev launch Chrome (headless) and checks, in Chrome 159 terms, what
 * went wrong before:
 * - a page refresh after a live content script update must still show the new code (Chrome keeps its own copy of a
 *   manifest content script until the extension loads again);
 * - saving the config must reload the extension and leave it running (the extension reloading itself from its worker
 *   switched it off for good);
 * - the worker must still be connected to the dev server after that;
 * - saving a content script must not reload the extension: an open extension page (the options page) stays open with
 *   what was typed in it (Chrome closes every extension page when an extension is loaded again).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable } from "../../src";
import { sendControlCommand } from "../../src/dev/control-bridge";
import { startDevServer, type DevServerHandle } from "../../src/dev";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";

const enabled = process.env.EXTKIT_E2E === "1";
// E2E_CHROMIUM=edge or opera runs the same checks against that browser (BROWSER_PATH, or where it installs itself).
const target = process.env.E2E_CHROMIUM === "edge" ? "edge" : process.env.E2E_CHROMIUM === "opera" ? "opera" : "chrome";
const exe = (target === "chrome" ? process.env.CHROME_PATH : target === "edge" ? process.env.EDGE_PATH : process.env.OPERA_PATH) ?? findBrowserExecutable(target);
const run = enabled && exe ? test : test.skip;

let root = "";
let page: ReturnType<typeof Bun.serve> | undefined;
let dev: DevServerHandle | undefined;
let browser: WebDriverBiDiClient | undefined;
let debugPort = 0;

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

const configSource = (description: string) =>
  JSON.stringify({
    browser: target,
    manifestVersion: 3,
    manifest: { name: "Launched reload probe", version: "0.1.0", description },
    // Headless, and no sandbox: CI runners have neither a display nor user namespaces.
    webExt: { chromiumArgs: ["--headless=new", "--no-sandbox", "--disable-gpu"] },
  });

beforeAll(async () => {
  if (!enabled || !exe) return;
  root = await mkdtemp(join(tmpdir(), "extkit-e2e-launched-"));
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "launched-e2e", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), configSource("first"));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("ONE"));
  await Bun.write(join(root, "entrypoints", "options", "index.html"), `<!doctype html><html><body><input id="i"><script type="module" src="./main.ts"></script></body></html>\n`);
  await Bun.write(join(root, "entrypoints", "options", "main.ts"), "console.log('options');\n");
  page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html><title>t</title><p>page</p>", { headers: { "content-type": "text/html" } }) });
}, 30_000);

afterAll(async () => {
  browser?.close();
  dev?.stop();
  page?.stop(true);
  if (root) await rm(root, { recursive: true, force: true }).catch(() => {});
});

async function connectBrowser(): Promise<WebDriverBiDiClient> {
  const portFile = join(root, ".extkit", `profile-${target}`, "DevToolsActivePort");
  for (let i = 0; i < 100; i++) {
    const text = (await Bun.file(portFile).text().catch(() => "")).trim();
    if (text) {
      debugPort = Number(text.split("\n")[0]);
      break;
    }
    await Bun.sleep(100);
  }
  const wsUrl = ((await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
  return WebDriverBiDiClient.connect(wsUrl, 5000);
}

/** Opens a URL in a new tab and returns a handle to read it. */
async function openTab(url: string) {
  const { targetId } = await browser!.send<{ targetId: string }>("Target.createTarget", { url });
  let pageWs = "";
  for (let i = 0; i < 50 && !pageWs; i++) {
    const list = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as Array<{ id: string; webSocketDebuggerUrl?: string }>;
    pageWs = list.find((t) => t.id === targetId)?.webSocketDebuggerUrl ?? "";
    if (!pageWs) await Bun.sleep(100);
  }
  const tab = await WebDriverBiDiClient.connect(pageWs, 5000);
  const evaluate = async (expression: string): Promise<string> => {
    const res = await tab.send<{ result: { value?: string } }>("Runtime.evaluate", { expression, returnByValue: true });
    return res.result.value ?? "";
  };
  return {
    evaluate,
    probe: () => evaluate(`document.documentElement.getAttribute("data-extkit-probe") ?? ""`),
    text: () => evaluate(`document.body ? document.body.innerText : ""`),
    async reload() {
      await tab.send("Page.reload", {});
      await Bun.sleep(1500);
    },
    async close() {
      tab.close();
      await browser!.send("Target.closeTarget", { targetId }).catch(() => {});
    },
  };
}

async function waitFor(read: () => Promise<string>, want: string | ((v: string) => boolean), ms: number): Promise<string> {
  const ok = typeof want === "string" ? (v: string) => v === want : want;
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    last = await read().catch(() => "");
    if (ok(last)) return last;
    await Bun.sleep(200);
  }
  return last;
}

async function waitForEvents(kind: string, count: number, ms: number): Promise<number> {
  const end = Date.now() + ms;
  let n = 0;
  while (Date.now() < end) {
    n = dev!.getTimeline().filter((e) => e.kind === kind).length;
    if (n >= count) return n;
    await Bun.sleep(200);
  }
  return n;
}

run(
  "chrome launched by dev: refresh keeps the saved content script, and a config save leaves the extension running",
  async () => {
    dev = await startDevServer(root, { browser: target, open: true, chromiumBinary: exe });
    expect(dev.extensionId).toBeTruthy();
    browser = await connectBrowser();

    const tab = await openTab(`http://localhost:${page!.port}/`);
    let options: Awaited<ReturnType<typeof openTab>> | undefined;
    try {
      expect(await waitFor(() => tab.probe(), "ONE", 20_000)).toBe("ONE");
      // The content script comes from the manifest, so it can run before the extension's worker has connected to the dev
      // server. A save made before that has nobody to tell (CI's slower runner hit this), so wait for the worker.
      expect(await waitForEvents("sw-startup", 1, 20_000), "the worker never connected to the dev server").toBeGreaterThanOrEqual(1);
      const started = dev.getTimeline().filter((e) => e.kind === "sw-startup").length;

      // An extension page that is open while the content script is saved.
      options = await openTab(`chrome-extension://${dev.extensionId}/options/index.html`);
      expect(await waitFor(() => options!.evaluate(`document.readyState`), "complete", 10_000)).toBe("complete");
      await options.evaluate(`window.__alive = "yes"; document.getElementById("i").value = "typed"; 1`);

      // Live update, then a refresh. Before the fix the refresh brought "ONE" back.
      await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("TWO"));
      expect(await waitFor(() => tab.probe(), "TWO", 20_000)).toBe("TWO");
      await Bun.sleep(4000); // a reload of the extension over DevTools used to follow the injection within this time
      // The save did not restart the extension, and the open options page is the same page with its text.
      expect(dev.getTimeline().filter((e) => e.kind === "sw-startup").length).toBe(started);
      expect(await options.evaluate(`(window.__alive ?? "gone") + "|" + (document.getElementById("i")?.value ?? "")`)).toBe("yes|typed");
      await tab.reload();
      expect(await waitFor(() => tab.probe(), "TWO", 20_000)).toBe("TWO");

      // A config save reloads the whole extension. It must come back with the new manifest and keep working.
      await Bun.write(join(root, "extkit.config.jsonc"), configSource("second"));
      // A fresh tab per try: while the extension is being loaded again its URLs show an error page that never updates.
      const readManifest = async () => {
        const t = await openTab(`chrome-extension://${dev!.extensionId}/manifest.json`);
        try {
          await Bun.sleep(600);
          return await t.text();
        } finally {
          await t.close();
        }
      };
      const text = await waitFor(readManifest, (v) => v.includes('"second"'), 30_000);
      expect(text).toContain('"second"');
      await tab.reload();
      expect(await waitFor(() => tab.probe(), "TWO", 20_000)).toBe("TWO");

      // The worker reconnected to the dev server after the reload, so the next save is still heard.
      expect(dev.getTimeline().filter((e) => e.kind === "sw-startup").length).toBeGreaterThan(started);
      await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("THREE"));
      expect(await waitFor(() => tab.probe(), "THREE", 20_000)).toBe("THREE");
    } catch (err) {
      console.error("dev timeline at failure:", dev.getTimeline().map((e) => e.kind + (e.error ? `(${e.error})` : "")).join(","));
      throw err;
    } finally {
      await options?.close();
      await tab.close();
    }
  },
  180_000,
);

run(
  "chrome launched by dev: extkit navigate and extkit eval work (they used to fail, as they only spoke Firefox's protocol)",
  async () => {
    // The dev server from the test above is still running.
    expect(dev, "this test follows the one above").toBeTruthy();
    const url = `http://localhost:${page!.port}/?from=navigate`;
    const nav = await sendControlCommand(root, "navigate", { url });
    expect(nav.error).toBeUndefined();
    expect(nav.ok).toBe(true);
    const where = async () => {
      const res = await sendControlCommand<{ result?: string }>(root, "eval", { expression: "location.href" });
      return res.ok ? String(res.result?.result ?? "") : `error: ${res.error}`;
    };
    let seen = "";
    for (let i = 0; i < 40 && seen !== url; i++) {
      seen = await where();
      if (seen !== url) await Bun.sleep(250);
    }
    expect(seen).toBe(url);
    const sum = await sendControlCommand<{ result?: number }>(root, "eval", { expression: "Promise.resolve(40 + 2)" });
    expect(sum.result?.result).toBe(42);
    const bad = await sendControlCommand(root, "eval", { expression: "throw new Error('boom')" });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).toContain("boom");
  },
  60_000,
);
