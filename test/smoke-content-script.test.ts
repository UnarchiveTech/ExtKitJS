import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionWorldSeen, runBrowserFixture } from "../src/quality/rehearsal";

// A stand-in for a browser's debugging port: /json/list names one page, and its WebSocket answers Runtime.enable by
// reporting the JavaScript worlds the page has.
const servers: Array<{ stop: (force?: boolean) => void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

function fakeBrowser(contexts: Array<{ origin: string; type: string }>): { port: number } {
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv): Response | undefined {
      const url = new URL(req.url);
      if (url.pathname === "/json/list") {
        return Response.json([{ type: "page", url: "http://127.0.0.1:9/allowed", webSocketDebuggerUrl: `ws://127.0.0.1:${server.port as number}/page` }]);
      }
      if (srv.upgrade(req, { data: {} })) return undefined;
      return new Response("no", { status: 404 });
    },
    websocket: {
      message(ws, data) {
        const msg = JSON.parse(String(data)) as { id: number; method: string };
        ws.send(JSON.stringify({ id: msg.id, result: {} }));
        if (msg.method === "Runtime.enable") {
          contexts.forEach((c, i) => ws.send(JSON.stringify({ method: "Runtime.executionContextCreated", params: { context: { id: i + 1, origin: c.origin, auxData: { type: c.type } } } })));
        }
      },
    },
  });
  servers.push(server);
  return { port: server.port as number };
}

const PAGE = "http://127.0.0.1:9/allowed";

test("an isolated world owned by the extension means a content script ran", async () => {
  const { port } = fakeBrowser([
    { origin: "http://127.0.0.1:9", type: "default" },
    { origin: "chrome-extension://abc", type: "isolated" },
  ]);
  expect(await extensionWorldSeen(port, PAGE, "abc", 2000)).toBe("yes");
});

test("a loaded page with no world of the extension means no content script ran", async () => {
  const { port } = fakeBrowser([{ origin: "http://127.0.0.1:9", type: "default" }]);
  expect(await extensionWorldSeen(port, PAGE, "abc", 400)).toBe("no");
});

test("a page that never loaded gives no answer, instead of a false failure", async () => {
  const { port } = fakeBrowser([{ origin: "://", type: "default" }]);
  expect(await extensionWorldSeen(port, PAGE, "abc", 400)).toBe("unknown");
});

test("a world of another extension does not count", async () => {
  const { port } = fakeBrowser([
    { origin: "http://127.0.0.1:9", type: "default" },
    { origin: "chrome-extension://other", type: "isolated" },
  ]);
  expect(await extensionWorldSeen(port, PAGE, "abc", 400)).toBe("no");
});

test("a passing smoke run says when no content script matched the test page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-smoke-note-"));
  try {
    const manifest = { manifest_version: 3, name: "x", version: "1" };
    await Bun.write(join(dir, "c.js"), "");
    await Bun.write(join(dir, "manifest.json"), JSON.stringify({ ...manifest, content_scripts: [{ matches: ["https://only.example/*"], js: ["c.js"] }] }));
    const spec = { expectedDir: dir, actualDir: dir, allowedUrl: "http://127.0.0.1:1/allowed", excludedUrl: "http://127.0.0.1:1/excluded", expectedBgReply: { ok: true } };
    const simulate = async () => ({ allowedInjected: false, excludedInjected: false, bgReply: { ok: true } });
    const skipped = await runBrowserFixture(spec, { simulate });
    expect(skipped.passed).toBe(true);
    expect(skipped.summary.join("\n")).toContain("content script injection was NOT checked");
    // A script that covers the page is checked, so there is no such note.
    await Bun.write(join(dir, "manifest.json"), JSON.stringify({ ...manifest, content_scripts: [{ matches: ["<all_urls>"], exclude_matches: ["*://*/excluded"], js: ["c.js"] }] }));
    const covered = await runBrowserFixture(spec, { simulate: async () => ({ allowedInjected: true, excludedInjected: false, bgReply: { ok: true } }) });
    expect(covered.summary.join("\n")).not.toContain("NOT checked");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("smoke --url fails when no content script in the manifest matches the page", async () => {
  const { checkContentScriptOnUrl } = await import("../src/quality/rehearsal");
  const dir = await mkdtemp(join(tmpdir(), "extkit-smoke-url-"));
  try {
    await Bun.write(join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "x", version: "1", content_scripts: [{ matches: ["https://shop.example/*"], js: ["c.js"] }] }));
    const miss = await checkContentScriptOnUrl(dir, "https://other.example/cart");
    expect(miss).toMatchObject({ covered: false, passed: false });
    expect(miss.note).toContain("no content script in the manifest matches");
    // Covered, and Firefox pages are not run: the manifest answer stands.
    const ff = await checkContentScriptOnUrl(dir, "https://shop.example/cart", { browser: "firefox" });
    expect(ff).toMatchObject({ covered: true, passed: true, injected: "unknown" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--url and --host-map are read from the command line", async () => {
  const proc = Bun.spawn([process.execPath, "src/cli.ts", "smoke", "--host-map", "bad"], { stdout: "pipe", stderr: "pipe" });
  const err = await new Response(proc.stderr).text();
  expect(await proc.exited).toBe(2);
  expect(err).toContain("Invalid --host-map");
});
