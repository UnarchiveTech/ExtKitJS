// `ext.storage` runs one small function inside the extension. Here that function runs in this process against stand-ins for
// the two storage APIs (Chrome's callbacks, Firefox's Promises); the real browsers are covered in test/e2e/test-storage.e2e.test.ts.
import { afterEach, expect, test } from "bun:test";
import { createStorageHelpers, runStorageOp } from "../src/testing/storage-helpers";

type Store = Record<string, unknown>;

function area(data: Store, style: "callback" | "promise", fail?: string) {
  const pick = (keys: unknown): Store => {
    if (keys == null) return { ...data };
    const list = typeof keys === "string" ? [keys] : (keys as string[]);
    return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]));
  };
  const impl = {
    set: (items: Store) => void Object.assign(data, items),
    get: (keys: unknown) => pick(keys),
    remove: (keys: string | string[]) => void [keys].flat().forEach((k) => delete data[k]),
    clear: () => void Object.keys(data).forEach((k) => delete data[k]),
  } as unknown as Record<string, (arg?: never) => unknown>;
  return Object.fromEntries(
    Object.entries(impl).map(([name, fn]) => [
      name,
      style === "promise"
        ? async (arg?: never) => fn(arg)
        : (...params: unknown[]) => {
            const done = params.pop() as (v: unknown) => void;
            if (fail) (globalThis as { chrome?: { runtime: { lastError?: { message: string } } } }).chrome!.runtime.lastError = { message: fail };
            done(fail ? undefined : fn(params[0] as never));
          },
    ]),
  );
}

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.chrome;
  delete g.browser;
});

/** An `evaluate` that runs the function here, as the browser would run it there. */
const local = (async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args)) as never;

test("works with Chrome's callback-style storage", async () => {
  const data: Store = {};
  g.chrome = { runtime: {}, storage: { local: area(data, "callback"), session: area({}, "callback") } };
  const storage = createStorageHelpers(local);
  await storage.set({ theme: "dark", count: 2, nested: { a: [1, 2] } });
  expect(await storage.get()).toEqual({ theme: "dark", count: 2, nested: { a: [1, 2] } });
  expect(await storage.get("theme")).toEqual({ theme: "dark" });
  expect(await storage.get(["count", "missing"])).toEqual({ count: 2 });
  await storage.remove("theme");
  expect(await storage.get()).toEqual({ count: 2, nested: { a: [1, 2] } });
  await storage.clear();
  expect(await storage.get()).toEqual({});
});

test("works with Firefox's Promise-style storage, and picks the area asked for", async () => {
  const local1: Store = {};
  const session: Store = {};
  g.browser = { runtime: {}, storage: { local: area(local1, "promise"), session: area(session, "promise") } };
  const storage = createStorageHelpers(local);
  await storage.set({ a: 1 });
  await storage.set({ b: 2 }, "session");
  expect(local1).toEqual({ a: 1 });
  expect(session).toEqual({ b: 2 });
  expect(await storage.get(null, "session")).toEqual({ b: 2 });
  await storage.clear("session");
  expect(session).toEqual({});
});

test("a missing storage area says what to check", async () => {
  g.chrome = { runtime: {}, storage: {} };
  await expect(createStorageHelpers(local, { retryMs: 0 }).get()).rejects.toThrow('"storage" permission');
  delete g.chrome;
  await expect(runStorageOp("get", "local", "null")).rejects.toThrow("storage.local is not available");
});

test("a storage API that shows up a moment late is waited for", async () => {
  const data: Store = {};
  g.chrome = { runtime: {}, storage: {} };
  setTimeout(() => {
    (g.chrome as { storage: Record<string, unknown> }).storage.local = area(data, "callback");
  }, 300);
  await createStorageHelpers(local, { retryMs: 3000 }).set({ ready: true });
  expect(data).toEqual({ ready: true });
});

test("an error the browser reports is passed on", async () => {
  g.chrome = { runtime: {}, storage: { local: area({}, "callback", "QUOTA_BYTES exceeded") } };
  await expect(createStorageHelpers(local).set({ big: "x" })).rejects.toThrow("QUOTA_BYTES exceeded");
});

test("an unknown operation is refused", async () => {
  g.chrome = { runtime: {}, storage: { local: area({}, "callback") } };
  await expect(runStorageOp("explode", "local", "null")).rejects.toThrow('Unknown storage operation "explode"');
});
