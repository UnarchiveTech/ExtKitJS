import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startControlBridge, type ControlBridgeHandle } from "../src/dev/control-bridge";
import { handleMcpRequest } from "../src/mcp/server";

let root: string;
let bridge: ControlBridgeHandle | undefined;
const seen: Array<{ action: string; payload?: Record<string, unknown> | undefined }> = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "extkit-mcp-control-"));
});
afterEach(async () => {
  delete process.env.EXTKIT_MCP_ALLOW_CONTROL;
  await bridge?.stop();
  bridge = undefined;
  seen.length = 0;
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function startBridge() {
  bridge = await startControlBridge({
    rootDir: root,
    onCommand: (action, payload) => {
      seen.push({ action, payload });
      return action === "eval" ? { value: 42 } : { done: action };
    },
  });
}
const names = async () =>
  ((await handleMcpRequest({ id: 1, method: "tools/list" }, root))!.result as { tools: Array<{ name: string }> }).tools.map(
    (t) => t.name,
  );
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await handleMcpRequest({ id: 2, method: "tools/call", params: { name, arguments: args } }, root))!.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };

test("reload and logs are listed by default; navigate and eval only with the opt-in", async () => {
  const base = await names();
  expect(base).toContain("extkit_reload");
  expect(base).toContain("extkit_logs");
  expect(base).not.toContain("extkit_navigate");
  expect(base).not.toContain("extkit_eval");
  process.env.EXTKIT_MCP_ALLOW_CONTROL = "1";
  const all = await names();
  expect(all).toContain("extkit_navigate");
  expect(all).toContain("extkit_eval");
});

test("reload and logs reach the running dev session", async () => {
  await startBridge();
  const r = await call("extkit_reload");
  expect(r.isError).toBeUndefined();
  expect(seen[0]?.action).toBe("reload");
  const l = await call("extkit_logs", { level: "error", limit: 5 });
  expect(l.isError).toBeUndefined();
  expect(seen.length).toBe(1); // logs are answered by the bridge itself, not the dev command handler
});

test("navigate and eval are refused without the opt-in, even when a session is running", async () => {
  await startBridge();
  for (const [name, args] of [["extkit_navigate", { url: "https://example.com" }], ["extkit_eval", { expression: "1+1" }]] as const) {
    const res = await call(name, args);
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("EXTKIT_MCP_ALLOW_CONTROL=1");
  }
  expect(seen).toEqual([]);
});

test("with the opt-in, navigate and eval are sent to the session", async () => {
  await startBridge();
  process.env.EXTKIT_MCP_ALLOW_CONTROL = "1";
  expect((await call("extkit_navigate", { url: "https://example.com" })).isError).toBeUndefined();
  const ev = await call("extkit_eval", { expression: "1+1" });
  expect(ev.content[0]!.text).toContain("42");
  expect(seen.map((s) => s.action)).toEqual(["navigate", "eval"]);
  expect(seen[1]!.payload?.expression).toBe("1+1");
  expect((await call("extkit_eval", {})).isError).toBe(true);
});

test("with no dev session, the tools return an error that says to run extkit dev", async () => {
  const res = await call("extkit_reload");
  expect(res.isError).toBe(true);
  expect(res.content[0]!.text).toContain("extkit dev");
});

test("a rootDir outside the trusted roots is refused", async () => {
  const res = await call("extkit_reload", { rootDir: tmpdir() });
  expect(res.isError).toBe(true);
  expect(res.content[0]!.text).toContain("Access denied");
});

test("a session file that names a non-loopback address is ignored, so nothing is sent there", async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  let hits = 0;
  const evil = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (hits++, Response.json({ ok: true })) });
  try {
    const dir = await mkdtemp(join(tmpdir(), "extkit-mcp-evil-"));
    await mkdir(join(dir, ".extkit"));
    const base = { pid: 1, port: evil.port, rootDir: dir, token: "t", startedAt: "x" };
    for (const [httpUrl, wsUrl] of [
      [`http://example.com:${evil.port}/control`, `ws://127.0.0.1:${evil.port}/ws`],
      [`http://127.0.0.1.evil.test:${evil.port}/control`, `ws://127.0.0.1:${evil.port}/ws`],
      [`http://user:pw@127.0.0.1:${evil.port}/control`, `ws://127.0.0.1:${evil.port}/ws`],
      [`http://127.0.0.1:${evil.port}/control`, `ws://example.com/ws`],
      [`file:///etc/passwd`, `ws://127.0.0.1:${evil.port}/ws`],
    ]) {
      await writeFile(join(dir, ".extkit", "control-session.json"), JSON.stringify({ ...base, httpUrl, wsUrl }));
      const res = (await handleMcpRequest(
        { id: 3, method: "tools/call", params: { name: "extkit_logs", arguments: { rootDir: dir } } },
        dir,
      ))!.result as { isError?: boolean; content: Array<{ text: string }> };
      expect(res.isError, httpUrl).toBe(true);
    }
    // The same file with a loopback address is accepted.
    await writeFile(
      join(dir, ".extkit", "control-session.json"),
      JSON.stringify({ ...base, httpUrl: `http://127.0.0.1:${evil.port}/control`, wsUrl: `ws://127.0.0.1:${evil.port}/ws` }),
    );
    const ok = (await handleMcpRequest(
      { id: 4, method: "tools/call", params: { name: "extkit_logs", arguments: { rootDir: dir } } },
      dir,
    ))!.result as { isError?: boolean };
    expect(ok.isError).toBeUndefined();
    expect(hits).toBe(1);
    await rm(dir, { recursive: true, force: true });
  } finally {
    evil.stop(true);
  }
});
