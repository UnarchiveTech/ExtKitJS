// `fakeBrowser` is the same implementation as the preview stand-in (src/testing/fake-extension.ts), so it has the same fidelity.
// These are the gaps a project found when it moved its hand-written mocks to `fakeBrowser`.
import { expect, test } from "bun:test";
import { createFakeBrowserApi, createFakeStorage } from "../src/testing/fake-browser";
import { fakeBrowser } from "../src/testing";

test("values are copied on write and on read, so a test cannot pass by sharing an object with the code under test", async () => {
  const api = createFakeBrowserApi();
  const settings = { theme: { dark: true }, list: [1] };
  await api.storage.local.set({ settings });
  settings.theme.dark = false; // changed after writing
  const first = (await api.storage.local.get("settings")) as { settings: typeof settings };
  expect(first.settings.theme.dark).toBe(true);
  first.settings.list.push(2); // changed after reading
  expect(((await api.storage.local.get("settings")) as { settings: typeof settings }).settings.list).toEqual([1]);
  await api.storage.local.set({ gone: undefined });
  expect(await api.storage.local.get()).toEqual({ settings: { theme: { dark: true }, list: [1] } });
});

test("get takes an object of defaults", async () => {
  const api = createFakeBrowserApi();
  await api.storage.local.set({ a: 1 });
  expect(await api.storage.local.get({ a: 0, b: "fallback" })).toEqual({ a: 1, b: "fallback" });
  expect(await api.storage.sync.get({ nothing: 5 })).toEqual({ nothing: 5 });
  expect(await api.storage.local.get([])).toEqual({});
});

test("the standalone storage area copies and takes defaults too", async () => {
  const area = createFakeStorage();
  const item = { n: 1 };
  await area.set({ item });
  item.n = 2;
  expect(await area.get({ item: null, other: 7 })).toEqual({ item: { n: 1 }, other: 7 });
});

test("storage.session and storage.onChanged exist; session is separate from local", async () => {
  const api = createFakeBrowserApi();
  const seen: unknown[] = [];
  api.storage.onChanged.addListener((changes, area) => seen.push([changes, area]));
  await api.storage.session.set({ token: "t" });
  await api.storage.local.set({ token: "L" });
  expect(await api.storage.session.get("token")).toEqual({ token: "t" });
  expect(await api.storage.local.get("token")).toEqual({ token: "L" });
  expect(seen).toEqual([
    [{ token: { newValue: "t" } }, "session"],
    [{ token: { newValue: "L" } }, "local"],
  ]);
  await expect(api.storage.managed.set({ a: 1 })).rejects.toThrow("read-only");
});

test("reset() keeps object identity: a saved handle reads the new, empty data, and nothing the test added is lost", async () => {
  const api = createFakeBrowserApi();
  const { local, session } = api.storage;
  const runtime = api.runtime;
  await local.set({ a: 1 });
  await session.set({ s: 1 });
  api.runtime.onMessage.addListener(() => {});
  api.reset();
  expect(api.storage.local).toBe(local);
  expect(api.storage.session).toBe(session);
  expect(api.runtime).toBe(runtime);
  expect(await local.get()).toEqual({});
  expect(await session.get()).toEqual({});
  await local.set({ b: 2 });
  expect(await api.storage.local.get()).toEqual({ b: 2 }); // the handle and the property are the same storage
  expect(await api.runtime.sendMessage("anyone?")).toBeUndefined(); // the listener from before the reset is gone
});

test("the fakeBrowser singleton resets in place, too", async () => {
  const { local } = fakeBrowser.storage;
  await local.set({ x: 1 });
  fakeBrowser.reset();
  expect(fakeBrowser.storage.local).toBe(local);
  expect(await local.get()).toEqual({});
});

test("tabs, permissions, alarms, notifications and contextMenus exist and work", async () => {
  const api = createFakeBrowserApi("abc", { manifest: { permissions: ["storage"], optional_permissions: ["tabs"] } });
  expect(await api.tabs.query({ active: true })).toHaveLength(1);
  expect(await api.permissions.contains({ permissions: ["storage"] })).toBe(true);
  expect(await api.permissions.request({ permissions: ["tabs"] })).toBe(true);
  expect(await api.permissions.contains({ permissions: ["tabs"] })).toBe(true);
  const fired: string[] = [];
  api.alarms.onAlarm.addListener((a: { name: string }) => fired.push(a.name));
  await api.alarms.create("soon", { when: Date.now() + 5 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(fired).toEqual(["soon"]);
  expect(await api.notifications.create("n", { type: "basic", title: "T", message: "M" })).toBe("n");
  expect(api.contextMenus.create({ id: "m", title: "Menu" })).toBe("m");
  await api.action.setBadgeText({ text: "5" });
  expect(await api.action.getBadgeText({})).toBe("5");
  expect(api.runtime.getURL("page.html")).toBe("chrome-extension://abc/page.html");
});

test("reset() also clears alarms, granted permissions and the call log", async () => {
  const api = createFakeBrowserApi("abc", { manifest: { optional_permissions: ["tabs"] } });
  await api.permissions.request({ permissions: ["tabs"] });
  await api.alarms.create("later", { delayInMinutes: 60 });
  expect(api.calls.length).toBeGreaterThan(0);
  api.reset();
  expect(await api.permissions.contains({ permissions: ["tabs"] })).toBe(false);
  expect(await api.alarms.getAll()).toEqual([]);
  expect(api.calls.map((c) => c.api)).toEqual(["permissions.contains", "alarms.getAll"]);
});

test("an API the fake does not have warns once and answers undefined instead of throwing", async () => {
  const api = createFakeBrowserApi();
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
  try {
    expect(await (api as unknown as { printing: { getPrinters: () => Promise<unknown> } }).printing.getPrinters()).toBeUndefined();
    await (api as unknown as { printing: { getPrinters: () => Promise<unknown> } }).printing.getPrinters();
  } finally {
    console.warn = original;
  }
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("[extkit fakeBrowser] printing.getPrinters");
});

test("runtime.connect works inside one context: onConnect gets the other end, messages and disconnects cross", async () => {
  const api = createFakeBrowserApi();
  const log: unknown[] = [];
  api.runtime.onConnect.addListener((port: any) => {
    port.onMessage.addListener((m: unknown) => port.postMessage({ echo: m }));
    port.onDisconnect.addListener(() => log.push("server saw the disconnect"));
  });
  const port = api.runtime.connect({ name: "p" });
  port.onMessage.addListener((m: unknown) => log.push(m));
  port.postMessage({ n: 1 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  port.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(log).toEqual([{ echo: { n: 1 } }, "server saw the disconnect"]);

  const lonely = createFakeBrowserApi().runtime.connect();
  let message = "";
  lonely.onDisconnect.addListener(() => void (message = "disconnected"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(message).toBe("disconnected");
});
