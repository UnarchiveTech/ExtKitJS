import { afterEach, beforeEach, expect, test } from "bun:test";
import { createFakeStorage } from "../src/testing/fake-browser";
import { i18n } from "../src/runtime/i18n";
import { createRpcClient, registerRpcService } from "../src/runtime/rpc";
import { storage } from "../src/storage";

const g = globalThis as any;
let saved: { browser: unknown; chrome: unknown };

beforeEach(() => {
  saved = { browser: g.browser, chrome: g.chrome };
  g.browser = undefined;
  g.chrome = undefined;
});
afterEach(() => {
  g.browser = saved.browser;
  g.chrome = saved.chrome;
});

// ---------- storage ----------

test("storage: falls back to in-memory when no browser API exists", async () => {
  const item = storage.defineItem("local:mem-a", { fallback: 7 });
  expect(await item.getValue()).toBe(7);
  await item.setValue(9);
  expect(await item.getValue()).toBe(9);
  await item.removeValue();
  expect(await item.getValue()).toBe(7);
});

test("storage: unprefixed keys default to local and fallback objects are cloned", async () => {
  const item = storage.defineItem<{ n: number }>("mem-b", { fallback: { n: 1 } });
  const a = await item.getValue();
  a.n = 99;
  expect((await item.getValue()).n).toBe(1);
});

test("storage: uses the browser storage area and routes by prefix", async () => {
  const local = createFakeStorage();
  const sync = createFakeStorage();
  g.chrome = { storage: { local, sync } };
  const item = storage.defineItem("sync:theme", { fallback: "light" });
  await item.setValue("dark");
  expect(await sync.get("theme")).toEqual({ theme: "dark" });
  expect(await local.get("theme")).toEqual({});
  expect(await item.getValue()).toBe("dark");
});

test("storage: watchers fire on setValue and can unsubscribe", async () => {
  const item = storage.defineItem("local:watched", { fallback: 0 });
  const seen: Array<[number, number]> = [];
  const off = item.watch((n, o) => seen.push([n, o]));
  await item.setValue(1);
  await item.setValue(2);
  off();
  await item.setValue(3);
  expect(seen).toEqual([
    [1, 0],
    [2, 1],
  ]);
});

test("storage: versioned migrations run once, in order", async () => {
  const area = createFakeStorage();
  g.chrome = { storage: { local: area } };
  await area.set({ cfg: { name: "x" }, "cfg$": { v: 1 } });
  const order: number[] = [];
  const item = storage.defineItem<{ name: string; a?: boolean; b?: boolean }>("local:cfg", {
    fallback: { name: "" },
    version: 3,
    migrations: {
      2: (v) => (order.push(2), { ...v, a: true }),
      3: (v) => (order.push(3), { ...v, b: true }),
    },
  });
  expect(await item.getValue()).toEqual({ name: "x", a: true, b: true });
  await item.getValue();
  expect(order).toEqual([2, 3]);
  expect((await area.get("cfg$"))["cfg$"]).toEqual({ v: 3 });
});

test("storage: secure items are encrypted at rest and round-trip", async () => {
  const area = createFakeStorage();
  g.chrome = { storage: { local: area } };
  const item = storage.defineSecureItem("local:token", { fallback: "", password: "pw-123" });
  await item.setValue("hunter2");
  const raw = JSON.stringify(await area.get("token"));
  expect(raw).not.toContain("hunter2");
  expect(await item.getValue()).toBe("hunter2");
});

test("storage: a wrong password does not reveal the secret", async () => {
  const area = createFakeStorage();
  g.chrome = { storage: { local: area } };
  await storage.defineSecureItem("local:tok2", { fallback: "", password: "right" }).setValue("secret-value");
  const wrong = storage.defineSecureItem("local:tok2", { fallback: "fb", password: "wrong" });
  let result: unknown;
  try {
    result = await wrong.getValue();
  } catch {
    result = "threw";
  }
  expect(result).not.toBe("secret-value");
});

// ---------- rpc ----------

function fakeRuntime(id = "ext-1") {
  const listeners: Array<(...a: any[]) => any> = [];
  const runtime = {
    id,
    onMessage: { addListener: (fn: any) => listeners.push(fn) },
    sendMessage: (msg: unknown) =>
      new Promise((resolve) => {
        for (const fn of listeners) {
          const keep = fn(msg, { id }, resolve);
          if (keep) return;
        }
        resolve(undefined);
      }),
  };
  return { runtime, listeners };
}

test("rpc: client calls reach the registered service and return results", async () => {
  const { runtime } = fakeRuntime();
  g.browser = { runtime };
  registerRpcService("math", { add: (a: number, b: number) => a + b, async slow() { return "ok"; } });
  const client = createRpcClient<{ add(a: number, b: number): Promise<number>; slow(): Promise<string> }>("math");
  expect(await client.add(2, 3)).toBe(5);
  expect(await client.slow()).toBe("ok");
});

test("rpc: handler errors surface as rejections with the message", async () => {
  const { runtime } = fakeRuntime();
  g.browser = { runtime };
  registerRpcService("boom", { fail: () => { throw new Error("kaput"); } });
  const client = createRpcClient<{ fail(): Promise<never> }>("boom");
  await expect(client.fail()).rejects.toThrow("kaput");
});

test("rpc: inherited and unknown methods are not callable", async () => {
  const { runtime, listeners } = fakeRuntime();
  g.browser = { runtime };
  registerRpcService("svc", { ok: () => 1 });
  const msg = (method: string) => ({ __extkitRpc: true, service: "svc", method, args: [] });
  for (const method of ["toString", "constructor", "__proto__", "missing"]) {
    let responded = false;
    const ret = listeners[0]!(msg(method), { id: "ext-1" }, () => (responded = true));
    expect(ret).toBeUndefined();
    expect(responded).toBe(false);
  }
});

test("rpc: messages from a different extension id are rejected", async () => {
  const { runtime, listeners } = fakeRuntime("ext-1");
  g.browser = { runtime };
  registerRpcService("svc", { ok: () => 1 });
  let res: any;
  listeners[0]!({ __extkitRpc: true, service: "svc", method: "ok", args: [] }, { id: "attacker" }, (r: unknown) => (res = r));
  expect(res.ok).toBe(false);
  expect(res.error).toContain("Unauthorized");
});

test("rpc: calling without a runtime rejects clearly", async () => {
  const client = createRpcClient<{ x(): Promise<void> }>("none");
  await expect(client.x()).rejects.toThrow(/unavailable/);
});

// ---------- i18n ----------

test("i18n: returns the key when a message is missing", () => {
  expect(i18n.t("definitely_missing_key")).toBe("definitely_missing_key");
});

test("i18n: interpolates named variables and registered messages", () => {
  i18n.registerMessages("en", { greet: "Hello {name}!" });
  g.browser = { i18n: { getUILanguage: () => "en", getMessage: () => "" } };
  expect(i18n.t("greet", { name: "Ada" })).toBe("Hello Ada!");
});

test("i18n: ICU plural selects exact, one and other branches", () => {
  i18n.registerMessages("en", { items: "{count, plural, =0{No items} one{# item} other{# items}}" });
  g.browser = { i18n: { getUILanguage: () => "en", getMessage: () => "" } };
  expect(i18n.t("items", 0)).toBe("No items");
  expect(i18n.t("items", 1)).toBe("1 item");
  expect(i18n.t("items", 5)).toBe("5 items");
});

test("i18n: unresolved placeholders stay visible instead of throwing", () => {
  i18n.registerMessages("en", { partial: "Hi {who} and {other}" });
  g.browser = { i18n: { getUILanguage: () => "en", getMessage: () => "" } };
  expect(i18n.t("partial", { who: "A" })).toBe("Hi A and {other}");
});
