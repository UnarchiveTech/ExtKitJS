/**
 * Real-Chrome check of `extkit preview --fake-api`. Opt-in (`bun run test:e2e`).
 *
 * Starts the preview command on a small project, opens its popup and options page in Chrome tabs, and checks that the
 * pages run with the stand-in: seeded storage, a click that writes it, another page's write arriving as an event, data kept
 * across a reload, the manifest name in the language shown, a message from one page answered by another, a canned answer
 * for a message nobody listens to, a language picked in the address, and the call log in `window.__extkitPreview`. With
 * `--background` the built background script runs in the preview: it answers a message, receives `onInstalled` and talks over a port.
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
const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");

let root = "";
let profile = "";
let chrome: ReturnType<typeof Bun.spawn> | undefined;
let preview: ReturnType<typeof Bun.spawn> | undefined;
let debugPort = 0;
let base = "";

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

beforeAll(async () => {
  if (!enabled || !exe) return;
  root = await mkdtemp(join(tmpdir(), "extkit-e2e-preview-"));
  const put = (name: string, text: string) => Bun.write(join(root, name), text);
  await put("package.json", JSON.stringify({ name: "preview-e2e", version: "1.0.0", private: true }));
  await put("extkit.config.jsonc", JSON.stringify({ manifestVersion: 3, manifest: { name: "__MSG_extName__", default_locale: "en", version: "1.0.0", description: "d", permissions: ["storage"] } }));
  await put("public/_locales/en/messages.json", JSON.stringify({ extName: { message: "Preview App" }, hello: { message: "Hello $1" } }));
  await put(
    "entrypoints/background.ts",
    `chrome.runtime.onInstalled.addListener((d: { reason: string }) => { chrome.storage.local.set({ installedReason: d.reason }); });
chrome.runtime.onMessage.addListener((m: any, _s: unknown, send: (v: unknown) => void) => { if (m?.type === "bg-ping") send({ pong: true, from: "background" }); });
chrome.runtime.onConnect.addListener((port: any) => { port.onMessage.addListener((m: unknown) => port.postMessage({ bgEcho: m })); });
`,
  );
  await put("entrypoints/popup/index.html", `<!doctype html><html><head><title>Popup</title></head><body><p id="out">loading</p><button id="b">count</button><script type="module" src="./main.ts"></script></body></html>\n`);
  await put(
    "entrypoints/popup/main.ts",
    `const out = document.getElementById("out")!;
const show = async () => { const s = await chrome.storage.local.get({ count: 0, theme: "none" }); out.textContent = chrome.i18n.getMessage("hello", "Ada") + " | count=" + s.count + " theme=" + s.theme + " | " + chrome.runtime.getManifest().name; };
document.getElementById("b")!.onclick = async () => { const s = await chrome.storage.local.get({ count: 0 }); await chrome.storage.local.set({ count: s.count + 1 }); };
chrome.storage.onChanged.addListener(() => show());
await show();
`,
  );
  await put("entrypoints/options/index.html", `<!doctype html><html><head><title>Options</title></head><body><p id="o">options</p><script type="module" src="./main.ts"></script></body></html>\n`);
  await put("entrypoints/options/main.ts", `chrome.storage.local.set({ theme: "from-options" });\n`);
  await put("seed.json", JSON.stringify({ local: { theme: "dark", count: 5 } }));
  await put("public/probe-inject.js", "window.__injected = (window.__injected || 0) + 1;\n");
  await put("mocks.json", JSON.stringify({ getUser: { name: "Ada" } }));
  await put("public/_locales/de/messages.json", JSON.stringify({ extName: { message: "Vorschau" }, hello: { message: "Hallo $1" } }));
  await put(
    "entrypoints/options/main.ts",
    `chrome.storage.local.set({ theme: "from-options" });
chrome.runtime.onMessage.addListener((m: any, _s: unknown, send: (v: unknown) => void) => { if (m?.type === "double") send({ result: m.n * 2 }); });
`,
  );

  const previewPort = await freePort();
  base = `http://127.0.0.1:${previewPort}`;
  preview = Bun.spawn([process.execPath, CLI, "preview", root, "--fake-api", "--storage", join(root, "seed.json"), "--messages", join(root, "mocks.json"), "--port", String(previewPort)], { stdout: "pipe", stderr: "pipe" });
  for (let i = 0; i < 200; i++) {
    if ((await fetch(`${base}/popup/index.html`).catch(() => undefined))?.ok) break;
    await Bun.sleep(100);
  }

  profile = await mkdtemp(join(tmpdir(), "extkit-e2e-preview-profile-"));
  debugPort = await freePort();
  chrome = Bun.spawn(
    [exe, "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, "--no-first-run", "--no-default-browser-check", "--no-sandbox", "--disable-gpu", "about:blank"],
    { stdout: "ignore", stderr: "ignore" },
  );
  for (let i = 0; i < 100; i++) {
    if ((await fetch(`http://127.0.0.1:${debugPort}/json/version`).catch(() => undefined))?.ok) break;
    await Bun.sleep(100);
  }
}, 60_000);

afterAll(async () => {
  chrome?.kill();
  preview?.kill();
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
    async text(selector: string): Promise<string> {
      const res = await tab.send<{ result: { value?: string } }>("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`, returnByValue: true });
      return res.result.value ?? "";
    },
    async eval(expression: string): Promise<void> {
      await tab.send("Runtime.evaluate", { expression, returnByValue: true });
    },
    /** Evaluates an expression (a Promise is awaited) and returns its value. */
    async value<T = unknown>(expression: string): Promise<T> {
      const res = await tab.send<{ result: { value?: T } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      return res.result.value as T;
    },
    /** Closes the tab itself (not only the connection to it): an open page keeps answering messages. */
    async close() {
      tab.close();
      await browser.send("Target.closeTarget", { targetId }).catch(() => {});
      browser.close();
    },
  };
}

async function waitText(tab: Awaited<ReturnType<typeof openTab>>, selector: string, want: string | RegExp, ms = 8000): Promise<string> {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    last = await tab.text(selector);
    if (typeof want === "string" ? last === want : want.test(last)) return last;
    await Bun.sleep(100);
  }
  return last;
}

run(
  "preview --fake-api: the popup runs with seeded storage, and the pages share it",
  async () => {
    const popup = await openTab(`${base}/popup/index.html`);
    const options: Array<Awaited<ReturnType<typeof openTab>>> = [];
    try {
      expect(await waitText(popup, "#out", /count=5/)).toBe("Hello Ada | count=5 theme=dark | Preview App");

      await popup.eval(`document.getElementById("b").click()`);
      expect(await waitText(popup, "#out", /count=6/)).toContain("count=6");

      // The options page writes; the popup, still open, hears it.
      options.push(await openTab(`${base}/options/index.html`));
      expect(await waitText(popup, "#out", /theme=from-options/)).toContain("theme=from-options");

      // Opened again, the popup shows what was kept; ?extkit-reset goes back to the seed.
      const again = await openTab(`${base}/popup/index.html`);
      options.push(again);
      expect(await waitText(again, "#out", /count=6/)).toContain("theme=from-options");
      const reset = await openTab(`${base}/popup/index.html?extkit-reset`);
      options.push(reset);
      expect(await waitText(reset, "#out", /count=5/)).toBe("Hello Ada | count=5 theme=dark | Preview App");
    } finally {
      await popup.close();
      for (const t of options) await t.close();
    }
  },
  60_000,
);

run(
  "preview --fake-api: a message from one page is answered by another, a canned answer covers the rest, and the language can be picked",
  async () => {
    const popup = await openTab(`${base}/popup/index.html`);
    const opened: Array<Awaited<ReturnType<typeof openTab>>> = [];
    try {
      await waitText(popup, "#out", /count=/); // the page has loaded and its script has run
      // Nobody else is open: the canned answer from --messages.
      expect(await popup.value(`chrome.runtime.sendMessage({ type: "getUser" })`)).toEqual({ name: "Ada" });

      // With the options page open, its listener answers.
      opened.push(await openTab(`${base}/options/index.html`));
      await Bun.sleep(500);
      expect(await popup.value(`chrome.runtime.sendMessage({ type: "double", n: 21 })`)).toEqual({ result: 42 });

      // The call log shows what the page did, and the stand-in reports an API it does not have only once.
      await popup.value(`chrome.action.setBadgeText({ text: "3" })`);
      await popup.value(`chrome.scripting.executeScript({})`);
      await popup.value(`chrome.scripting.executeScript({})`);
      const apis = await popup.value<string[]>(`__extkitPreview.calls.map((c) => c.api)`);
      expect(apis).toContain("runtime.sendMessage");
      expect(apis).toContain("action.setBadgeText");
      expect(await popup.value(`__extkitPreview.state.action.badgeText`)).toBe("3");
      expect(await popup.value<number>(`__extkitPreview.calls.filter((c) => c.api.startsWith("scripting")).length`)).toBe(2);

      // The language comes from the address.
      const german = await openTab(`${base}/popup/index.html?extkit-locale=de`);
      opened.push(german);
      expect(await waitText(german, "#out", /Hallo Ada/)).toContain("Hallo Ada");
    } finally {
      await popup.close();
      for (const t of opened) await t.close();
    }
  },
  60_000,
);

run("preview --fake-api: a file outside the build folder is not served", async () => {
  expect((await fetch(`${base}/..%2f..%2fpackage.json`)).status).toBe(404);
  expect((await fetch(`${base}/%2e%2e/package.json`)).status).toBe(404);
  expect((await fetch(`${base}/popup/index.html`)).headers.get("content-type")).toContain("text/html");
});

run(
  "preview --fake-api --background: the built background script runs, answers messages, gets onInstalled and talks over a port",
  async () => {
    const port = await freePort();
    const withBackground = Bun.spawn([process.execPath, CLI, "preview", root, "--fake-api", "--background", "--port", String(port)], { stdout: "pipe", stderr: "pipe" });
    const url = `http://127.0.0.1:${port}`;
    const tabs: Array<Awaited<ReturnType<typeof openTab>>> = [];
    try {
      for (let i = 0; i < 200; i++) {
        if ((await fetch(`${url}/popup/index.html`).catch(() => undefined))?.ok) break;
        await Bun.sleep(100);
      }
      expect((await fetch(`${url}/__extkit_preview/background.html`)).headers.get("content-type")).toContain("text/html");
      const popup = await openTab(`${url}/popup/index.html`);
      tabs.push(popup);
      await waitText(popup, "#out", /count=/);
      // The first page keeps the background in a hidden frame.
      let hosted = false;
      for (let i = 0; i < 40 && !hosted; i++) {
        hosted = await popup.value<boolean>(`document.querySelector("iframe[name=extkit-preview-background]") !== null`);
        if (!hosted) await Bun.sleep(100);
      }
      expect(hosted).toBe(true);
      await Bun.sleep(800); // the background script has loaded and onInstalled has run

      expect(await popup.value(`chrome.runtime.sendMessage({ type: "bg-ping" })`)).toEqual({ pong: true, from: "background" });
      expect(await popup.value(`chrome.storage.local.get("installedReason")`)).toEqual({ installedReason: "install" });
      expect(
        await popup.value(`new Promise((resolve) => { const p = chrome.runtime.connect({ name: "x" }); p.onMessage.addListener((m) => resolve(m)); p.postMessage({ n: 1 }); })`),
      ).toEqual({ bgEcho: { n: 1 } });

      // A second page reaches the same background, and does not start another one.
      const options = await openTab(`${url}/options/index.html`);
      tabs.push(options);
      await Bun.sleep(500);
      expect(await options.value<boolean>(`document.querySelector("iframe[name=extkit-preview-background]") === null`)).toBe(true);
      expect(await options.value(`chrome.runtime.sendMessage({ type: "bg-ping" })`)).toEqual({ pong: true, from: "background" });
    } finally {
      for (const tab of tabs) await tab.close();
      withBackground.kill();
    }
  },
  90_000,
);

run(
  "preview --fake-api: scripting, declarativeNetRequest, cookies, bookmarks, history and omnibox answer in a real page",
  async () => {
    const popup = await openTab(`${base}/popup/index.html?extkit-reset`);
    try {
      await waitText(popup, "#out", /count=/);
      expect(await popup.value(`chrome.scripting.executeScript({ target: { tabId: 1 }, func: (a, b) => a * b, args: [6, 7] }).then((r) => r[0].result)`)).toBe(42);

      // A file is run in the page, once for each call.
      await popup.value(`chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["probe-inject.js"] })`);
      await popup.value(`chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["probe-inject.js"] })`);
      expect(await popup.value<number>(`window.__injected`)).toBe(2);
      expect(await popup.value<string>(`chrome.scripting.executeScript({ target: { tabId: 1 }, files: ["missing.js"] }).then(() => "no error", (e) => e.message)`)).toContain("Could not load the script");

      await popup.value(`chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, action: { type: "block" }, condition: { urlFilter: "ads" } }] })`);
      expect(await popup.value<number>(`chrome.declarativeNetRequest.getDynamicRules().then((r) => r.length)`)).toBe(1);
      expect(await popup.value<string>(`chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, action: { type: "block" }, condition: {} }] }).then(() => "no error", (e) => e.message)`)).toContain("does not have a unique ID");

      await popup.value(`chrome.cookies.set({ url: "https://app.example.com/", name: "sid", value: "7", domain: "example.com", secure: true })`);
      expect(await popup.value<string>(`chrome.cookies.get({ url: "https://www.example.com/", name: "sid" }).then((c) => c.value + " " + c.domain)`)).toBe("7 .example.com");

      await popup.value(`chrome.bookmarks.create({ title: "Docs", url: "https://docs.test/" })`);
      expect(await popup.value<string>(`chrome.bookmarks.search("docs").then((r) => r.map((n) => n.title).join())`)).toBe("Docs");

      await popup.value(`chrome.history.addUrl({ url: "https://seen.test/" })`);
      expect(await popup.value<number>(`chrome.history.search({ text: "seen" }).then((r) => r.length)`)).toBe(1);

      // Events the browser would fire are fired from the page console with emit().
      expect(await popup.value<string>(`new Promise((resolve) => { chrome.omnibox.onInputChanged.addListener((text, suggest) => suggest([{ content: text, description: text + "!" }])); __extkitPreview.emit("omnibox.onInputChanged", "hi", (s) => resolve(s[0].description)); })`)).toBe("hi!");
      expect(await popup.value<number>(`__extkitPreview.state.cookies().length`)).toBe(1);
    } finally {
      await popup.close();
    }
  },
  60_000,
);
