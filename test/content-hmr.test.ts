import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { startDevServer } from "../src";
import { createDevReloadSnippet } from "../src/dev/snippets";

const TMP = join(import.meta.dir, ".tmp-content-hmr");

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(join(TMP, "entrypoints"), { recursive: true });
  await mkdir(join(TMP, "src", "shared", "content"), { recursive: true });
  await Bun.write(join(TMP, "package.json"), JSON.stringify({ name: "cs-hmr", version: "1.0.0" }));
  await Bun.write(join(TMP, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(
    join(TMP, "entrypoints", "overlay.content.ts"),
    `export default { matches: ["https://example.com/*"], main() { console.log("overlay"); } };\n`,
  );
  await Bun.write(
    join(TMP, "entrypoints", "ads.content.ts"),
    `export default { matches: ["https://ads.example.org/*"], world: "MAIN", allFrames: true, main() {} };\n`,
  );
  await Bun.write(
    join(TMP, "entrypoints", "lazy.content.ts"),
    `export default { matches: ["https://lazy.example.net/*"], registration: "runtime", main() {} };\n`,
  );
  await Bun.write(join(TMP, "entrypoints", "content.css"), `body { color: red; }\n`);
  await Bun.write(join(TMP, "src", "shared", "content", "helpers.ts"), `export const x = 1;\n`);
});

afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

/** Starts a dev server, runs `rebuild(path)` once a client is connected and resolves with the first message. */
async function firstMessageAfterRebuild(changed: string): Promise<string> {
  const dev = await startDevServer(TMP);
  try {
    return await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${dev.port}/__extkit_reload`);
      const timer = setTimeout(() => reject(new Error("timed out waiting for a dev message")), 10_000);
      ws.onopen = () => void dev.rebuild(changed);
      ws.onmessage = (ev) => {
        clearTimeout(timer);
        ws.close();
        resolve(String(ev.data));
      };
      ws.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  } finally {
    dev.stop();
  }
}

describe("content-script hot update: dev server side", () => {
  test("editing one content script sends content-hmr for that script only, not a reload", async () => {
    const msg = JSON.parse(await firstMessageAfterRebuild("entrypoints/overlay.content.ts"));
    expect(msg.type).toBe("content-hmr");
    expect(msg.target).toBe("content");
    expect(msg.scripts).toHaveLength(1);
    expect(msg.scripts[0]).toMatchObject({
      file: "content-scripts/overlay.js",
      matches: ["https://example.com/*"],
      allFrames: false,
      world: "ISOLATED",
    });
  });

  test("a MAIN-world, all-frames script keeps those settings in the update", async () => {
    const msg = JSON.parse(await firstMessageAfterRebuild("entrypoints/ads.content.ts"));
    expect(msg.type).toBe("content-hmr");
    expect(msg.scripts).toEqual([
      { file: "content-scripts/ads.js", matches: ["https://ads.example.org/*"], allFrames: true, world: "MAIN" },
    ]);
  });

  test("a change with no single script to name updates every manifest-registered script, never a runtime-registered one", async () => {
    const msg = JSON.parse(await firstMessageAfterRebuild("entrypoints/content.css"));
    expect(msg.type).toBe("content-hmr");
    expect(msg.scripts.map((s: { file: string }) => s.file).sort()).toEqual(["content-scripts/ads.js", "content-scripts/overlay.js"]);
  });

  test("shared code that only looks like a content folder reloads the extension", async () => {
    // A bare "reload" (no target) restarts the whole extension.
    expect(await firstMessageAfterRebuild("src/shared/content/helpers.ts")).toBe("reload");
  });

  test("a change to the background script reloads the extension, not the content scripts", async () => {
    const msg = JSON.parse(await firstMessageAfterRebuild("entrypoints/background.ts"));
    expect(msg).toEqual({ type: "reload", target: "background" });
  });
});

// The background reloader of a dev build, run against a fake `chrome` and WebSocket.
describe("content-script hot update: injected background client", () => {
  type Call = { kind: string; [k: string]: unknown };
  const cleanupEvents: string[] = [];
  let counter = 0;
  const g = globalThis as Record<string, unknown>;
  const saved = { chrome: g.chrome, WebSocket: g.WebSocket };
  // The snippet reads `chrome` and `WebSocket` when a message arrives, so each run's fakes are installed for its sends.
  afterEach(() => {
    cleanupEvents.length = 0;
    g.chrome = saved.chrome;
    g.WebSocket = saved.WebSocket;
  });

  async function run(chromeApis: { scripting?: boolean; tabs: Array<{ id?: number; url?: string }> }) {
    const calls: Call[] = [];
    const sockets: Array<{ url: string; onmessage?: (ev: { data: string }) => void; sent: string[]; readyState: number }> = [];
    class FakeSocket {
      readyState = 1;
      sent: string[] = [];
      onmessage?: (ev: { data: string }) => void;
      onopen?: () => void;
      onclose?: () => void;
      constructor(public url: string) {
        sockets.push(this);
      }
      send(data: string) {
        this.sent.push(data);
      }
    }
    const fakeChrome = {
      runtime: { reload: () => calls.push({ kind: "reload" }), lastError: undefined },
      tabs: {
        query: (q: unknown, cb: (tabs: unknown[]) => void) => {
          calls.push({ kind: "query", q });
          cb(chromeApis.tabs);
        },
      },
      ...(chromeApis.scripting === false
        ? {}
        : {
            scripting: {
              executeScript: (opts: Record<string, unknown>, cb?: () => void) => {
                calls.push({ kind: "execute", target: opts.target, files: opts.files, world: opts.world, hasFunc: typeof opts.func === "function" });
                if (typeof opts.func === "function") {
                  // Run the injected function as the page would, against a recording `window`.
                  const savedWindow = g.window;
                  g.window = { dispatchEvent: (e: { type: string }) => cleanupEvents.push(e.type) };
                  try { (opts.func as () => void)(); } finally { g.window = savedWindow; }
                }
                cb?.();
              },
            },
          }),
    };
    const install = () => {
      g.WebSocket = FakeSocket;
      g.chrome = fakeChrome;
    };
    install();
    const file = join(TMP, `snippet-${counter++}.mjs`);
    await Bun.write(file, createDevReloadSnippet(41999));
    try {
      await import(file);
      expect(sockets).toHaveLength(1);
      expect(sockets[0]!.url).toBe("ws://127.0.0.1:41999/__extkit_reload");
      return {
        calls,
        socket: sockets[0]!,
        send: (data: unknown) => {
          install();
          sockets[0]!.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) });
        },
      };
    } finally {
      g.chrome = saved.chrome;
      g.WebSocket = saved.WebSocket;
    }
  }

  const update = {
    type: "content-hmr",
    target: "content",
    scripts: [{ file: "content-scripts/overlay.js", matches: ["https://example.com/*"], allFrames: false, world: "ISOLATED" }],
  };

  test("cleans the old script up, then injects the new file into each matching tab, without a reload", async () => {
    const { calls, send, socket } = await run({ tabs: [{ id: 7, url: "https://example.com/a" }, { id: 9, url: "https://example.com/b" }] });
    send(update);
    expect(calls.find((c) => c.kind === "reload")).toBeUndefined();
    expect(calls[0]).toEqual({ kind: "query", q: { url: ["https://example.com/*"] } });
    // The cleanup function tells the running script to tear down (its onInvalidated handlers) once per tab.
    expect(cleanupEvents).toEqual(["__extkit_cs_cleanup", "__extkit_cs_cleanup"]);
    const executes = calls.filter((c) => c.kind === "execute");
    // Per tab: first the cleanup function, then the new file, in that order.
    expect(executes).toEqual([
      { kind: "execute", target: { tabId: 7, allFrames: false }, files: undefined, world: undefined, hasFunc: true },
      { kind: "execute", target: { tabId: 7, allFrames: false }, files: ["content-scripts/overlay.js"], world: "ISOLATED", hasFunc: false },
      { kind: "execute", target: { tabId: 9, allFrames: false }, files: undefined, world: undefined, hasFunc: true },
      { kind: "execute", target: { tabId: 9, allFrames: false }, files: ["content-scripts/overlay.js"], world: "ISOLATED", hasFunc: false },
    ]);
    // Each injection is reported back to the dev server.
    const events = socket.sent.map((s) => JSON.parse(s)).filter((m) => m.event.kind === "content-injection");
    expect(events.map((e) => e.event.url)).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  test("MAIN world and all frames are honoured", async () => {
    const { calls, send } = await run({ tabs: [{ id: 3, url: "https://ads.example.org/" }] });
    send({ type: "content-hmr", target: "content", scripts: [{ file: "content-scripts/ads.js", matches: ["https://ads.example.org/*"], allFrames: true, world: "MAIN" }] });
    const inject = calls.filter((c) => c.kind === "execute" && !c.hasFunc);
    expect(inject).toEqual([{ kind: "execute", target: { tabId: 3, allFrames: true }, files: ["content-scripts/ads.js"], world: "MAIN", hasFunc: false }]);
  });

  test("tabs without an id are skipped, and no tabs means nothing is injected", async () => {
    const { calls, send } = await run({ tabs: [{ url: "https://example.com/" }] });
    send(update);
    expect(calls.filter((c) => c.kind === "execute")).toHaveLength(0);
    expect(calls.find((c) => c.kind === "reload")).toBeUndefined();
  });

  test("without chrome.scripting the extension reloads instead", async () => {
    const { calls, send } = await run({ scripting: false, tabs: [{ id: 1, url: "https://example.com/" }] });
    send(update);
    expect(calls).toEqual([{ kind: "reload" }]);
  });

  test("the plain reload messages still reload the extension; page-level targets do not", async () => {
    const a = await run({ tabs: [] });
    a.send("reload");
    expect(a.calls).toEqual([{ kind: "reload" }]);
    const b = await run({ tabs: [] });
    b.send({ type: "reload", target: "background" });
    expect(b.calls).toEqual([{ kind: "reload" }]);
    const d = await run({ tabs: [] });
    // The server falls back to this when an update has no script to inject.
    d.send({ type: "reload", target: "content" });
    expect(d.calls).toEqual([{ kind: "reload" }]);
    const c = await run({ tabs: [] });
    c.send({ type: "reload", target: "popup" });
    c.send({ type: "css-swap", target: "popup" });
    expect(c.calls).toEqual([]);
  });
});
