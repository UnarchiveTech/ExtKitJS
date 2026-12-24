import { afterAll, beforeAll, expect, test } from "bun:test";
import { WebDriverBiDiClient } from "../src/browsers/bidi";

/** A BiDi endpoint that records the params of every webExtension.install and validates them like Firefox does. */
const seen: unknown[] = [];
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve<undefined>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      if (srv.upgrade(req)) return;
      return new Response("ok");
    },
    websocket: {
      message(ws, msg) {
        const { id, method, params } = JSON.parse(String(msg)) as {
          id: number;
          method: string;
          params: { extensionData?: { type?: string; path?: unknown; value?: unknown } };
        };
        if (method !== "webExtension.install") {
          ws.send(JSON.stringify({ id, type: "success", result: {} }));
          return;
        }
        seen.push(params);
        const d = params.extensionData;
        const need = d?.type === "base64" ? d.value : d?.path;
        if (typeof need !== "string") {
          ws.send(JSON.stringify({ id, type: "error", error: "invalid argument", message: `Expected "extensionData.${d?.type === "base64" ? "value" : "path"}" to be a string` }));
        } else {
          ws.send(JSON.stringify({ id, type: "success", result: { extension: "x@y" } }));
        }
      },
    },
  });
});

afterAll(() => server.stop(true));

const connect = () => WebDriverBiDiClient.connect(`ws://127.0.0.1:${server.port}/session`, 1000);

test("a Chrome DevTools Protocol error reply rejects the request with its message", async () => {
  const cdp = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      return srv.upgrade(req) ? undefined : new Response("no", { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const { id } = JSON.parse(String(raw)) as { id: number };
        ws.send(JSON.stringify({ id, error: { code: -32000, message: "Cannot load extension" } }));
      },
    },
  });
  try {
    const client = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${cdp.port}/`, 1000);
    try {
      await expect(client.send("Extensions.loadUnpacked", { path: "/x" })).rejects.toThrow("Cannot load extension");
    } finally {
      client.close();
    }
  } finally {
    cdp.stop(true);
  }
});

test("installExtension sends an unpacked folder as extensionData.path, as the BiDi spec and Firefox require", async () => {
  const client = await connect();
  try {
    expect(await client.installExtension({ type: "path", value: "/tmp/ext" })).toEqual({ extension: "x@y" });
    expect(seen.at(-1)).toEqual({ extensionData: { type: "path", path: "/tmp/ext" } });
  } finally {
    client.close();
  }
});

test("installExtension sends an archive on disk as path and a base64 archive as value", async () => {
  const client = await connect();
  try {
    await client.installExtension({ type: "archivePath", value: "/tmp/ext.xpi" });
    expect(seen.at(-1)).toEqual({ extensionData: { type: "archivePath", path: "/tmp/ext.xpi" } });
    await client.installExtension({ type: "base64", value: "UEsDBA==" });
    expect(seen.at(-1)).toEqual({ extensionData: { type: "base64", value: "UEsDBA==" } });
  } finally {
    client.close();
  }
});
