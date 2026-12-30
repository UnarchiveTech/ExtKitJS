import { expect, test } from "bun:test";
import { storage } from "../src/storage";

test("getItem, setItem, removeItem and watch work on a full key", async () => {
  const seen: unknown[] = [];
  const stop = storage.watch<number>("local:api-counter", (n) => seen.push(n));
  expect(await storage.getItem("local:api-counter")).toBeNull();
  await storage.setItem("local:api-counter", 3);
  expect(await storage.getItem("local:api-counter")).toBe(3);
  await storage.removeItem("local:api-counter");
  expect(await storage.getItem("local:api-counter")).toBeNull();
  stop();
  expect(seen.length).toBeGreaterThan(0);
});

test("snapshot and restore round-trip an area", async () => {
  await storage.setItem("session:snap-a", { x: 1 });
  const snap = await storage.snapshot("session");
  expect(snap["snap-a"]).toEqual({ x: 1 });
  await storage.removeItem("session:snap-a");
  await storage.restore("session", snap);
  expect(await storage.getItem("session:snap-a")).toEqual({ x: 1 });
});

test("getMeta and setMeta keep earlier keys", async () => {
  const item = storage.defineItem("local:meta-item", { fallback: 0 });
  expect(await item.getMeta()).toEqual({});
  await item.setMeta({ a: 1 });
  await item.setMeta({ b: 2 });
  expect(await item.getMeta()).toEqual({ a: 1, b: 2 });
});

test("a stored null is a value, not a missing key", async () => {
  const g = globalThis as { chrome?: unknown };
  const before = g.chrome;
  const data: Record<string, unknown> = { nullish: null };
  g.chrome = { storage: { local: { get: async (k: string) => (k in data ? { [k]: data[k] } : {}), set: async (o: Record<string, unknown>) => void Object.assign(data, o) } } };
  try {
    const item = storage.defineItem<string | null>("local:nullish", { fallback: "fb" });
    expect(await item.getValue()).toBeNull();
    expect(await storage.defineItem<string>("local:absent", { fallback: "fb" }).getValue()).toBe("fb");
  } finally {
    g.chrome = before;
  }
});
