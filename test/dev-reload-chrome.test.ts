import { expect, test } from "bun:test";
import { refreshUnpackedExtension } from "../src/browsers/browser";
import { DEV_KEEPALIVE_MS, reloadsWholeExtension, startDevServer } from "../src/dev";
import { createDevReloadSnippet } from "../src/dev/snippets";
import { writeFileRetrying } from "../src/dev/control-bridge";
import { mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A stand-in for Chrome's DevTools endpoint: it names its browser socket and records what that socket is sent. */
function fakeChrome() {
  const received: Array<{ method: string; params: { path?: string } }> = [];
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    fetch(req, srv): Response | undefined {
      const url = new URL(req.url);
      if (url.pathname === "/json/version") {
        return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser/x` });
      }
      if (srv.upgrade(req, { data: {} })) return;
      return new Response("no", { status: 404 });
    },
    websocket: {
      data: {} as Record<string, never>,
      message(ws, msg) {
        const parsed = JSON.parse(String(msg)) as { id: number; method: string; params: { path?: string } };
        received.push({ method: parsed.method, params: parsed.params });
        ws.send(JSON.stringify({ id: parsed.id, result: { id: "ext-id" } }));
      },
    },
  });
  return { server, received };
}

test("refreshUnpackedExtension asks Chrome to load the extension folder again", async () => {
  const { server, received } = fakeChrome();
  try {
    expect(await refreshUnpackedExtension(server.port!, "/work/dist/chrome-mv3", 0)).toBe(true);
    expect(received).toEqual([{ method: "Extensions.loadUnpacked", params: { path: "/work/dist/chrome-mv3" } }]);
  } finally {
    server.stop(true);
  }
});

test("refreshUnpackedExtension waits before loading, so it does not race the load in progress", async () => {
  const { server, received } = fakeChrome();
  try {
    const started = Date.now();
    await refreshUnpackedExtension(server.port!, "/x", 300);
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
    expect(received).toHaveLength(1);
  } finally {
    server.stop(true);
  }
});

test("refreshUnpackedExtension gives up quietly when there is no browser", async () => {
  const { server } = fakeChrome();
  const port = server.port!;
  server.stop(true);
  expect(await refreshUnpackedExtension(port, "/x", 0)).toBe(false);
});

test("the dev server speaks to its clients more often than Chrome stops an idle service worker", async () => {
  // Chrome stops an extension service worker after about 30 seconds without activity; a message on the socket counts.
  expect(DEV_KEEPALIVE_MS).toBeLessThan(30_000);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "extkit-keepalive-"));
  try {
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default defineBackground(() => {});\n");
    await Bun.write(join(dir, "extkit.config.ts"), "export default { manifest: { name: 'k', version: '1.0.0' } };\n");
    const handle = await startDevServer(dir);
    try {
      const messages: string[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/__extkit_reload`);
      ws.onmessage = (e) => messages.push(String(e.data));
      await new Promise((r) => (ws.onopen = r));
      await Bun.sleep(DEV_KEEPALIVE_MS + 1500);
      ws.close();
      expect(messages.some((m) => JSON.parse(m).type === "keepalive")).toBe(true);
    } finally {
      handle.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("reloadsWholeExtension: only the messages that make the worker reload the extension", () => {
  expect(reloadsWholeExtension("reload")).toBe(true);
  expect(reloadsWholeExtension(JSON.stringify({ type: "reload" }))).toBe(true);
  for (const target of ["background", "manifest", "content"]) {
    expect(reloadsWholeExtension(JSON.stringify({ type: "reload", target }))).toBe(true);
  }
  // A page reload, a stylesheet swap, content script injection and an already-external reload leave the extension alone.
  expect(reloadsWholeExtension(JSON.stringify({ type: "reload", target: "popup" }))).toBe(false);
  expect(reloadsWholeExtension(JSON.stringify({ type: "css-swap", target: "popup" }))).toBe(false);
  expect(reloadsWholeExtension(JSON.stringify({ type: "content-hmr", scripts: [] }))).toBe(false);
  expect(reloadsWholeExtension(JSON.stringify({ type: "reload", target: "background", external: true }))).toBe(false);
  expect(reloadsWholeExtension("not json")).toBe(false);
});

test("the worker's reload code ignores a reload that extkit does from outside", () => {
  const snippet = createDevReloadSnippet(12345);
  const guard = snippet.indexOf('msg?.type === "reload" && msg.external');
  expect(guard).toBeGreaterThan(-1);
  // The guard has to come before the branches that call chrome.runtime.reload().
  expect(guard).toBeLessThan(snippet.indexOf("chrome.runtime.reload()", snippet.indexOf("JSON.parse")));
  expect(guard).toBeLessThan(snippet.lastIndexOf("chrome.runtime.reload()"));
});

test("writeFileRetrying tries again while the file is busy, and gives up on other errors", async () => {
  // Windows: a just-deleted file is "pending delete" and writing it again fails with EPERM until its handle closes.
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls < 3) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  };
  await writeFileRetrying("/x", "y", flaky, 6, 1);
  expect(calls).toBe(3);

  calls = 0;
  const always = async () => {
    calls++;
    throw Object.assign(new Error("EPERM"), { code: "EPERM" });
  };
  await expect(writeFileRetrying("/x", "y", always, 4, 1)).rejects.toThrow("EPERM");
  expect(calls).toBe(4);

  calls = 0;
  const missing = async () => {
    calls++;
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };
  await expect(writeFileRetrying("/x", "y", missing, 4, 1)).rejects.toThrow("ENOENT");
  expect(calls).toBe(1);
});

test("stopping a control bridge keeps the session file of a newer dev server that replaced it", async () => {
  const { startControlBridge, getControlSessionPath } = await import("../src/dev/control-bridge");
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "extkit-bridge-race-"));
  try {
    const first = await startControlBridge({ rootDir: dir });
    // A second dev server in the same folder starts and writes its own session file before the first one finishes stopping.
    const second = await startControlBridge({ rootDir: dir });
    await first.stop();
    const onDisk = await Bun.file(getControlSessionPath(dir)).json();
    expect(onDisk.token).toBe(second.session.token);
    await second.stop();
    expect(await Bun.file(getControlSessionPath(dir)).exists()).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
