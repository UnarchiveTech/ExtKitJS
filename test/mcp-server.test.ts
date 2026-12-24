import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMcpRequest } from "../src/mcp/server";

let workspace: string;
let outside: string;

const call = (name: string, args: Record<string, unknown>, root = workspace) =>
  handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, root);

const textOf = (res: Awaited<ReturnType<typeof call>>) =>
  ((res?.result as any)?.content?.[0]?.text as string) ?? "";

beforeAll(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), "extkit-mcp-ws-")));
  outside = await realpath(await mkdtemp(join(tmpdir(), "extkit-mcp-out-")));
  await mkdir(join(workspace, "entrypoints"), { recursive: true });
  await Bun.write(join(workspace, "entrypoints", "background.ts"), "export default {};\n");
  await Bun.write(join(outside, "secret.json"), "{}");
});
afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test("initialize and tools/list follow the protocol", async () => {
  const init = await handleMcpRequest({ id: 1, method: "initialize" });
  expect((init?.result as any).serverInfo.name).toBe("extkitjs");
  const list = await handleMcpRequest({ id: 2, method: "tools/list" });
  const names = ((list?.result as any).tools as Array<{ name: string }>).map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining(["extkit_build", "extkit_audit", "extkit_check_wxt", "extkit_list_entrypoints"]),
  );
});

test("notifications and id-less messages get no response", async () => {
  expect(await handleMcpRequest({ method: "notifications/initialized" })).toBeNull();
  expect(await handleMcpRequest({ method: "tools/list" })).toBeNull();
});

test("unknown method returns JSON-RPC -32601", async () => {
  const res = await handleMcpRequest({ id: 3, method: "nope/nope" });
  expect(res?.error?.code).toBe(-32601);
});

test("unknown tool is reported as a tool error", async () => {
  const res = await call("extkit_rm_rf", {});
  expect((res?.result as any).isError).toBe(true);
  expect(textOf(res)).toContain("Unknown tool");
});

test("rootDir outside trusted roots is denied", async () => {
  const res = await call("extkit_list_entrypoints", { rootDir: outside });
  expect((res?.result as any).isError).toBe(true);
  expect(textOf(res)).toContain("Access denied");
});

test("path traversal out of the workspace is denied", async () => {
  const res = await call("extkit_list_entrypoints", { rootDir: join(workspace, "..", outside.split("/").pop()!) });
  expect((res?.result as any).isError).toBe(true);
  expect(textOf(res)).toContain("Access denied");
});

test("a symlink inside the workspace pointing outside is denied", async () => {
  const link = join(workspace, "escape");
  await symlink(outside, link);
  const res = await call("extkit_list_entrypoints", { rootDir: link });
  expect((res?.result as any).isError).toBe(true);
  expect(textOf(res)).toContain("Access denied");
});

test("prevManifestPath outside trusted roots is denied", async () => {
  const res = await call("extkit_audit", { prevManifestPath: join(outside, "secret.json") });
  expect((res?.result as any).isError).toBe(true);
  expect(textOf(res)).toContain("prevManifestPath");
});

test("a sibling directory sharing the workspace prefix is denied", async () => {
  const sibling = `${workspace}-evil`;
  await mkdir(sibling, { recursive: true });
  try {
    const res = await call("extkit_list_entrypoints", { rootDir: sibling });
    expect((res?.result as any).isError).toBe(true);
    expect(textOf(res)).toContain("Access denied");
  } finally {
    await rm(sibling, { recursive: true, force: true });
  }
});

test("EXTKIT_MCP_ROOTS extends the trusted roots", async () => {
  process.env.EXTKIT_MCP_ROOTS = outside;
  try {
    const res = await call("extkit_list_entrypoints", { rootDir: outside });
    expect(textOf(res)).not.toContain("Access denied");
  } finally {
    delete process.env.EXTKIT_MCP_ROOTS;
  }
});

test("list_entrypoints works inside the workspace", async () => {
  const res = await call("extkit_list_entrypoints", {});
  expect((res?.result as any).isError).toBeUndefined();
  expect(textOf(res)).toContain("background");
});
