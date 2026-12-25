import { afterEach, expect, test } from "bun:test";
import { extensionWorldSeen } from "../src/quality/rehearsal";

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
