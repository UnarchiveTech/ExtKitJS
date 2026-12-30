// `ext.permissions` runs one small function in the extension page. Here it runs in this process against a stand-in for the API;
// the real browsers are covered in test/e2e/test-permissions.e2e.test.ts.
import { afterEach, expect, test } from "bun:test";
import { createPermissionsHelpers, runPermissionsOp } from "../src/testing/permissions-helpers";

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.chrome;
  delete g.browser;
});

function stub(granted: { permissions: string[]; origins: string[] } = { permissions: ["storage"], origins: [] }) {
  const calls: string[] = [];
  const api = {
    getAll: async () => (calls.push("getAll"), { ...granted }),
    contains: async (set: { permissions?: string[] }) => (calls.push("contains"), (set.permissions ?? []).every((p) => granted.permissions.includes(p))),
    request: async (set: { permissions?: string[] }) => (calls.push("request"), granted.permissions.push(...(set.permissions ?? [])), true),
    remove: async (set: { permissions?: string[] }) => (calls.push("remove"), (granted.permissions = granted.permissions.filter((p) => !(set.permissions ?? []).includes(p))), true),
  };
  return { api, calls };
}

/** An `evaluate` that runs the function here, and records which of the two kinds of call it was. */
function evaluators() {
  const used: string[] = [];
  const make = (kind: string) => (async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => (used.push(kind), fn(...args))) as never;
  return { plain: make("plain"), gesture: make("gesture"), used };
}

test("each operation reaches the matching API call, with Chrome's or Firefox's namespace", async () => {
  const { api, calls } = stub();
  g.chrome = { permissions: api };
  const e = evaluators();
  const permissions = createPermissionsHelpers(e.plain, e.gesture);
  expect(await permissions.getAll()).toEqual({ permissions: ["storage"], origins: [] });
  expect(await permissions.contains({ permissions: ["storage"] })).toBe(true);
  expect(await permissions.grant({ permissions: ["alarms"] })).toBe(true);
  expect(await permissions.revoke({ permissions: ["alarms"] })).toBe(true);
  expect(calls).toEqual(["getAll", "contains", "request", "remove"]);

  delete g.chrome;
  const firefox = stub();
  g.browser = { permissions: firefox.api };
  await createPermissionsHelpers(e.plain, e.gesture).getAll();
  expect(firefox.calls).toEqual(["getAll"]);
});

test("only grant runs as a user gesture", async () => {
  g.chrome = { permissions: stub().api };
  const e = evaluators();
  const permissions = createPermissionsHelpers(e.plain, e.gesture);
  await permissions.getAll();
  await permissions.contains({});
  await permissions.revoke({});
  await permissions.grant({ permissions: ["x"] });
  expect(e.used).toEqual(["plain", "plain", "plain", "gesture"]);
});

test("a grant the browser never answers stops with an explanation after the timeout", async () => {
  g.chrome = { permissions: { request: () => new Promise(() => {}) } };
  const e = evaluators();
  const permissions = createPermissionsHelpers(e.plain, e.gesture);
  await expect(permissions.grant({ permissions: ["tabs"] }, { timeoutMs: 30 })).rejects.toThrow("waiting for the user to approve");
});

test("a missing API and an unknown operation are reported", async () => {
  await expect(runPermissionsOp("getAll", "null")).rejects.toThrow("permissions is not available");
  g.chrome = { permissions: stub().api };
  await expect(runPermissionsOp("explode", "null")).rejects.toThrow('Unknown permissions operation "explode"');
});
