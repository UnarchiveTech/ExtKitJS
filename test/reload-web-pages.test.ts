import { expect, test } from "bun:test";
import { reloadWebPages } from "../src/browsers/browser";

test("reloadWebPages reloads web pages only, and never throws", async () => {
  const reloaded: string[] = [];
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv): Response | undefined {
      const url = new URL(req.url);
      if (url.pathname === "/json/list") {
        const ws = (id: string) => `ws://127.0.0.1:${srv.port}/devtools/page/${id}`;
        return Response.json([
          { id: "web", type: "page", url: "http://localhost:3000/", webSocketDebuggerUrl: ws("web") },
          { id: "file", type: "page", url: "file:///tmp/a.html", webSocketDebuggerUrl: ws("file") },
          { id: "ext", type: "page", url: "chrome-extension://abc/popup.html", webSocketDebuggerUrl: ws("ext") },
          { id: "tools", type: "page", url: "devtools://devtools/bundled/inspector.html", webSocketDebuggerUrl: ws("tools") },
          { id: "worker", type: "service_worker", url: "http://localhost:3000/sw.js", webSocketDebuggerUrl: ws("worker") },
        ]);
      }
      if (srv.upgrade(req, { data: { id: url.pathname.split("/").pop() ?? "" } })) return;
      return new Response("no", { status: 404 });
    },
    websocket: {
      data: {} as { id: string },
      message(ws, msg) {
        const m = JSON.parse(String(msg)) as { id: number; method: string };
        if (m.method === "Page.reload") reloaded.push(ws.data.id);
        ws.send(JSON.stringify({ id: m.id, result: {} }));
      },
    },
  });
  try {
    expect(await reloadWebPages(server.port ?? 0)).toBe(2);
    expect(reloaded.sort()).toEqual(["file", "web"]);
  } finally {
    server.stop(true);
  }
  // Nothing listening: it answers 0 and does not throw.
  expect(await reloadWebPages(1)).toBe(0);
});
