import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebDriverBiDiClient } from "../src/browsers/bidi";
import { FIREFOX_INSTALL_WAIT_MS, describeBrowserExit, evalInBrowserTab, installFirefoxViaBiDi, navigateBrowserTab, pickPageTarget } from "../src/browsers/browser";
import { parseFlags } from "../src/cli/flags";
import { buildExtension } from "../src/build";

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  dirs.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function project(config: Record<string, unknown>): Promise<string> {
  const dir = tmp("extkit-ff-manifest-");
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.jsonc"), JSON.stringify(config));
  await Bun.write(join(dir, "entrypoints", "background.ts"), "export default defineBackground(() => {});\n");
  return dir;
}

async function manifestOf(dir: string, browser: "firefox" | "chrome", devReloadPort?: number) {
  const res = await buildExtension(dir, { browser, manifestVersion: 3, ...(devReloadPort ? { devReloadPort } : {}) });
  return (await Bun.file(join(res.outDir, "manifest.json")).json()) as { content_security_policy?: { extension_pages?: string } };
}

test("a Firefox dev build drops upgrade-insecure-requests from the extension page policy, so ws:// to the dev server is allowed", async () => {
  const dir = await project({ manifest: { name: "x", version: "1.0.0", description: "d" } });
  const csp = (await manifestOf(dir, "firefox", 4321)).content_security_policy?.extension_pages;
  expect(csp).toBe("script-src 'self'; object-src 'self'");
  expect(csp).not.toContain("upgrade-insecure-requests");
});

test("a user's own policy is kept in a Firefox dev build, minus upgrade-insecure-requests", async () => {
  const dir = await project({
    manifest: {
      name: "x",
      version: "1.0.0",
      description: "d",
      content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; upgrade-insecure-requests" },
    },
  });
  const csp = (await manifestOf(dir, "firefox", 4321)).content_security_policy?.extension_pages;
  expect(csp).toContain("'wasm-unsafe-eval'");
  expect(csp).not.toContain("upgrade-insecure-requests");
});

test("production Firefox builds and Chrome dev builds keep the manifest's policy untouched", async () => {
  const dir = await project({ manifest: { name: "x", version: "1.0.0", description: "d" } });
  expect((await manifestOf(dir, "firefox")).content_security_policy).toBeUndefined();
  expect((await manifestOf(dir, "chrome", 4321)).content_security_policy).toBeUndefined();
});

/** A stand-in for Firefox's BiDi endpoint that records every command and answers it. */
function fakeFirefox() {
  const methods: string[] = [];
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    fetch(req, srv): Response | undefined {
      if (srv.upgrade(req, { data: {} })) return;
      return new Response("no", { status: 404 });
    },
    websocket: {
      data: {} as Record<string, never>,
      message(ws, msg) {
        const parsed = JSON.parse(String(msg)) as { id: number; method: string };
        methods.push(parsed.method);
        ws.send(JSON.stringify({ type: "success", id: parsed.id, result: {} }));
      },
    },
  });
  return { server, methods };
}

test("closing a BiDi client that started a session ends the session first (Firefox allows only one)", async () => {
  const { server, methods } = fakeFirefox();
  try {
    const client = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${server.port}/session`, 2000);
    await client.newSession();
    client.close();
    await Bun.sleep(300);
    expect(methods).toEqual(["session.new", "session.end"]);
  } finally {
    server.stop(true);
  }
});

test("closing a BiDi client that never started a session sends nothing more", async () => {
  const { server, methods } = fakeFirefox();
  try {
    const client = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${server.port}/session`, 2000);
    client.close();
    await Bun.sleep(200);
    expect(methods).toEqual([]);
  } finally {
    server.stop(true);
  }
});

test("a content-script update tells Firefox's background to reload the extension afterwards, and Chrome's not to", async () => {
  const { createDevReloadSnippet } = await import("../src/dev/snippets");
  const snippet = createDevReloadSnippet(1);
  expect(snippet).toContain("if (msg.reloadAfter) setTimeout(() => chrome.runtime.reload(), 1500);");
  // The reload comes after the injection loop, never before it.
  expect(snippet.indexOf("msg.reloadAfter")).toBeGreaterThan(snippet.indexOf("chrome.scripting.executeScript"));
});

test("Firefox gets long enough to open its debugging port, and giving up is reported, not silent", async () => {
  expect(FIREFOX_INSTALL_WAIT_MS).toBeGreaterThanOrEqual(15_000);
  // Nothing listens on port 1: the install gives up and says so.
  expect(await installFirefoxViaBiDi(1, "/nowhere", 400)).toEqual({ loaded: false });
  const src = await Bun.file(join(import.meta.dir, "..", "src", "browsers", "browser.ts")).text();
  expect(src).toContain("Firefox did not accept the extension within");
});

test("navigate and eval pick an ordinary tab, never an extension page or DevTools", () => {
  const ws = "ws://x";
  const t = (id: string, type: string, url: string) => ({ id, type, url, webSocketDebuggerUrl: ws });
  expect(pickPageTarget([t("a", "service_worker", "chrome-extension://x/bg.js"), t("b", "page", "chrome-extension://x/popup.html"), t("c", "page", "https://example.com/")])?.id).toBe("c");
  expect(pickPageTarget([t("a", "page", "devtools://devtools/x"), t("b", "page", "about:blank")])?.id).toBe("b");
  expect(pickPageTarget([{ id: "n", type: "page", url: "https://a/" }])).toBeUndefined();
});

/** A stand-in for Chrome's DevTools endpoint: a page target listing and a page socket that answers two methods. */
function fakeChrome() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    fetch(req, srv): Response | undefined {
      const url = new URL(req.url);
      if (url.pathname === "/json/list") {
        return Response.json([{ id: "p", type: "page", url: "https://example.com/", webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/devtools/page/p` }]);
      }
      if (srv.upgrade(req, { data: {} })) return;
      return new Response("no", { status: 404 });
    },
    websocket: {
      data: {} as Record<string, never>,
      message(ws, msg) {
        const m = JSON.parse(String(msg)) as { id: number; method: string; params: Record<string, unknown> };
        calls.push({ method: m.method, params: m.params });
        if (m.method === "Runtime.evaluate" && String(m.params.expression).includes("throw")) {
          ws.send(JSON.stringify({ id: m.id, result: { exceptionDetails: { text: "Uncaught", exception: { description: "Error: boom" } } } }));
        } else if (m.method === "Runtime.evaluate") {
          ws.send(JSON.stringify({ id: m.id, result: { result: { type: "number", value: 42 } } }));
        } else {
          ws.send(JSON.stringify({ id: m.id, result: {} }));
        }
      },
    },
  });
  return { server, calls };
}

test("in Chrome, navigate sends Page.navigate and eval sends Runtime.evaluate, returning the value or the error", async () => {
  const { server, calls } = fakeChrome();
  try {
    expect(await navigateBrowserTab("chromium", server.port!, "https://example.org/")).toEqual({ navigated: true, url: "https://example.org/" });
    expect(await evalInBrowserTab("chromium", server.port!, "6 * 7")).toEqual({ result: 42 });
    await expect(evalInBrowserTab("chromium", server.port!, "throw new Error('boom')")).rejects.toThrow("boom");
    expect(calls.map((c) => c.method)).toEqual(["Page.navigate", "Runtime.evaluate", "Runtime.evaluate"]);
    expect(calls[0]?.params).toEqual({ url: "https://example.org/" });
    expect(calls[1]?.params).toMatchObject({ awaitPromise: true, returnByValue: true });
  } finally {
    server.stop(true);
  }
});

test("--open takes a page name or a web address, and a lone --open still means open the browser", () => {
  expect(parseFlags("dev", ["--open", "https://example.com/a?b=1"]).open).toBe("https://example.com/a?b=1");
  expect(parseFlags("dev", ["--open", "popup"]).open).toBe("popup");
  expect(parseFlags("dev", ["--open"]).open).toBe(true);
  // A folder after --open is still the project folder, not a page.
  expect(parseFlags("dev", ["--open", "./my-ext"]).open).toBe(true);
});

test("a Firefox that already quit is not waited for, and the message says how to find out why", async () => {
  const started = Date.now();
  expect(await installFirefoxViaBiDi(1, "/nowhere", 20_000, () => false)).toEqual({ loaded: false });
  expect(Date.now() - started).toBeLessThan(1000);
  const msg = describeBrowserExit("/x/firefox", 1);
  expect(msg).toContain("EXTKIT_DEBUG=1");
  expect(msg).toContain(".extkit/browser.log");
  expect(msg).toContain("exit code 1");
  // The docs quote the messages the tool prints.
  const page = await Bun.file(join(import.meta.dir, "..", "docs", "docs", "guide", "troubleshooting.md")).text();
  expect(page).toContain("The browser quit as soon as it started");
  expect(page).toContain("Firefox did not accept the extension");
});
