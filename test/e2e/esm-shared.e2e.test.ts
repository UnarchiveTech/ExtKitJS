/**
 * Real-Chrome check for ESM content scripts that share chunks with the popup. Opt-in (`bun run test:e2e`).
 * The content script and the popup import one module; the build puts it in a shared chunk, the content script is a
 * loader that imports it from the extension, and the page must see the script's effect.
 *
 * The page is also served with a strict CSP (`default-src 'none'`): the content script's `import()` of the extension URL
 * is not blocked by it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, findBrowserExecutable } from "../../src";
import { loadUnpackedViaCdp } from "../../src/browsers/browser";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";

const enabled = process.env.EXTKIT_E2E === "1";
const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
const run = enabled && exe ? test : test.skip;

let profile = "";
let project = "";
let proc: ReturnType<typeof Bun.spawn> | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let debugPort = 0;

const BLOB = "q".repeat(30) + Array.from({ length: 24_000 }, (_, i) => String.fromCharCode(97 + ((i * 7 + (i >> 3)) % 26))).join("");

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

beforeAll(async () => {
  if (!enabled || !exe) return;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const strict = new URL(req.url).pathname === "/strict";
      return new Response("<!doctype html><title>page</title><p>hello</p>", {
        headers: { "content-type": "text/html", ...(strict ? { "content-security-policy": "default-src 'none'" } : {}) },
      });
    },
  });
  project = await mkdtemp(join(tmpdir(), "extkit-e2e-esm-project-"));
  await mkdir(join(project, "entrypoints", "popup"), { recursive: true });
  await Bun.write(join(project, "package.json"), JSON.stringify({ name: "esm-shared", version: "1.0.0" }));
  await Bun.write(join(project, "shared.ts"), `export const BLOB = ${JSON.stringify(BLOB)};\n`);
  await Bun.write(join(project, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(join(project, "entrypoints", "popup", "index.html"), `<script type="module" src="./main.ts"></script>`);
  await Bun.write(join(project, "entrypoints", "popup", "main.ts"), `import { BLOB } from "../../shared";\ndocument.body.textContent = String(BLOB.length);\n`);
  await Bun.write(
    join(project, "entrypoints", "ui.content.ts"),
    `import { defineContentScript } from "extkitjs/client";\nimport { BLOB } from "../shared";\nexport default defineContentScript({ matches: ["http://127.0.0.1/*"], format: "esm", main() { document.documentElement.dataset.esmShared = String(BLOB.length); } });\n`,
  );
  profile = await mkdtemp(join(tmpdir(), "extkit-e2e-esm-"));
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
  if (project) await rm(project, { recursive: true, force: true }).catch(() => {});
});

async function datasetValue(url: string): Promise<string> {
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
          expression: `document.documentElement.dataset.esmShared ?? ""`,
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
  "chrome: a content script that shares a chunk with the popup runs, also under a strict page CSP",
  async () => {
    const build = await buildExtension(project, { browser: "chrome" });
    const loaded = await loadUnpackedViaCdp(debugPort, join(build.manifestPath, ".."), 10_000);
    expect(loaded.loaded).toBe(true);

    const base = `http://127.0.0.1:${server!.port}`;
    expect(await datasetValue(`${base}/`)).toBe(String(BLOB.length));
    expect(await datasetValue(`${base}/strict`)).toBe(String(BLOB.length));
  },
  90_000,
);
