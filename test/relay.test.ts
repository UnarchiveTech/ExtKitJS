// The background calls the content scripts of a tab, one frame, one document or every frame, with typed methods.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRelayClient, registerRelayService } from "../src/runtime/relay";

const g = globalThis as any;
let saved: { browser: unknown; chrome: unknown };
beforeEach(() => {
  saved = { browser: g.browser, chrome: g.chrome };
  g.chrome = undefined;
});
afterEach(() => {
  g.browser = saved.browser;
  g.chrome = saved.chrome;
});

type Listener = (msg: unknown, sender: unknown, send: (r: unknown) => void) => unknown;

/** A tab with frames: each frame has its own message listeners, as each content script does. */
function fakeTab(frames: Array<{ frameId: number; parentFrameId: number; url: string; documentId?: string; errorOccurred?: boolean }>) {
  const listeners = new Map<number, Listener[]>();
  const sent: Array<{ tabId: number; options: unknown }> = [];
  const runtimeFor = (frameId: number) => ({
    id: "ext-1",
    onMessage: { addListener: (l: Listener) => void listeners.set(frameId, [...(listeners.get(frameId) ?? []), l]) },
  });
  const deliver = (tabId: number, msg: unknown, options?: { frameId?: number; documentId?: string }) => {
    sent.push({ tabId, options });
    const frame = frames.find((f) => f.frameId === (options?.frameId ?? 0));
    if (!frame) return Promise.reject(new Error("Could not establish connection. Receiving end does not exist."));
    if (options?.documentId && options.documentId !== frame.documentId) return Promise.reject(new Error("No document with that id."));
    return new Promise((resolve) => {
      for (const l of listeners.get(frame.frameId) ?? []) {
        if (l(msg, { id: "ext-1" }, resolve) === true) return;
      }
      resolve(undefined); // nobody answers: the real API rejects or resolves with nothing
    });
  };
  const background = {
    runtime: { id: "ext-1" },
    tabs: { sendMessage: deliver },
    webNavigation: { getAllFrames: async () => frames },
  };
  return { runtimeFor, background, sent };
}

/** Registers a service "in" a frame: the content script of that frame sees its own runtime. */
function registerIn(tab: ReturnType<typeof fakeTab>, frameId: number, name: string, handlers: Record<string, (...a: never[]) => unknown>) {
  g.chrome = { runtime: tab.runtimeFor(frameId) };
  registerRelayService(name, handlers);
  g.chrome = tab.background;
}

type PageApi = { title(): string; double(n: number): Promise<number>; fail(): never };

test("one call reaches the top frame and returns its result, typed", async () => {
  const tab = fakeTab([{ frameId: 0, parentFrameId: -1, url: "https://a.test/" }]);
  registerIn(tab, 0, "page", { title: () => "A", double: async (n: number) => n * 2 });
  const page = createRelayClient<PageApi>("page");
  expect(await page.to({ tabId: 7 }).title()).toBe("A");
  expect(await page.to({ tabId: 7 }).double(21)).toBe(42);
  expect(tab.sent[0]).toEqual({ tabId: 7, options: undefined });
});

test("a frame and a document can be named, and a handler's error comes back as the error", async () => {
  const tab = fakeTab([
    { frameId: 0, parentFrameId: -1, url: "https://a.test/", documentId: "D0" },
    { frameId: 5, parentFrameId: 0, url: "https://b.test/", documentId: "D5" },
  ]);
  registerIn(tab, 0, "page", { title: () => "top", fail: () => { throw new Error("kaput"); } });
  registerIn(tab, 5, "page", { title: () => "child" });
  const page = createRelayClient<PageApi>("page");
  expect(await page.to({ tabId: 1, frameId: 5 }).title()).toBe("child");
  expect(await page.to({ tabId: 1, frameId: 5, documentId: "D5" }).title()).toBe("child");
  expect(tab.sent.at(-1)!.options).toEqual({ frameId: 5, documentId: "D5" });
  await expect(page.to({ tabId: 1, frameId: 5, documentId: "OLD" }).title()).rejects.toThrow("No document");
  await expect(page.to({ tabId: 1 }).fail()).rejects.toThrow("kaput");
  await expect(page.to({ tabId: 1, frameId: 99 }).title()).rejects.toThrow("Could not establish connection");
});

test("nobody registered the service: the error says so", async () => {
  const tab = fakeTab([{ frameId: 0, parentFrameId: -1, url: "https://a.test/" }]);
  registerIn(tab, 0, "other", { x: () => 1 });
  await expect(createRelayClient<PageApi>("page").to({ tabId: 3 }).title()).rejects.toThrow('nothing there registered "page"');
});

test("every frame is called; each outcome says what that frame answered or why it did not, and the others are not affected", async () => {
  const tab = fakeTab([
    { frameId: 0, parentFrameId: -1, url: "https://a.test/", documentId: "D0" },
    { frameId: 1, parentFrameId: 0, url: "https://ads.test/", documentId: "D1" },
    { frameId: 2, parentFrameId: 0, url: "https://b.test/", documentId: "D2" },
    { frameId: 3, parentFrameId: 0, url: "https://broken.test/", errorOccurred: true },
  ]);
  registerIn(tab, 0, "page", { title: () => "top" });
  registerIn(tab, 2, "page", { title: () => { throw new Error("frame 2 failed"); } });
  const outcomes = await createRelayClient<PageApi>("page").toFrames(9).title();
  expect(outcomes).toEqual([
    { frameId: 0, documentId: "D0", url: "https://a.test/", status: "fulfilled", value: "top" },
    { frameId: 1, documentId: "D1", url: "https://ads.test/", status: "rejected", kind: "remote", error: expect.stringContaining('nothing there registered "page"') },
    { frameId: 2, documentId: "D2", url: "https://b.test/", status: "rejected", kind: "remote", error: "frame 2 failed" },
  ]);
  // Each frame is called with its own document, so one that navigated meanwhile is not answered for.
  expect(tab.sent.map((s) => s.options)).toEqual([{ frameId: 0, documentId: "D0" }, { frameId: 1, documentId: "D1" }, { frameId: 2, documentId: "D2" }]);
});

test("frames can be chosen by id or by a filter on their address", async () => {
  const tab = fakeTab([
    { frameId: 0, parentFrameId: -1, url: "https://a.test/" },
    { frameId: 1, parentFrameId: 0, url: "https://ads.test/" },
    { frameId: 2, parentFrameId: 0, url: "https://b.test/x" },
  ]);
  for (const id of [0, 1, 2]) registerIn(tab, id, "page", { title: () => `f${id}` });
  const page = createRelayClient<PageApi>("page");
  expect((await page.toFrames(1, { frameIds: [2] }).title()).map((o) => o.frameId)).toEqual([2]);
  const own = await page.toFrames(1, { filter: (f) => !f.url.includes("ads.") && f.parentFrameId >= 0 }).title();
  expect(own.map((o) => o.status === "fulfilled" && o.value)).toEqual(["f2"]);
});

test("without the webNavigation permission the all-frames call says what to add", async () => {
  g.chrome = { runtime: { id: "ext-1" }, tabs: { sendMessage: async () => undefined } };
  await expect(createRelayClient<PageApi>("page").toFrames(1).title()).rejects.toThrow('"webNavigation" permission');
});

test("messages from another extension are refused, and unknown or inherited methods are not callable", () => {
  let listener!: Listener;
  g.chrome = { runtime: { id: "ext-1", onMessage: { addListener: (l: Listener) => (listener = l) } } };
  registerRelayService("page", { title: () => "A" });
  const msg = (method: string, service = "page") => ({ __extkitRelay: true, service, method, args: [] });

  let reply: unknown;
  expect(listener(msg("title"), { id: "someone-else" }, (r) => (reply = r))).toBe(true);
  expect(reply).toEqual({ ok: false, error: 'Unauthorized relay sender "someone-else"' });

  for (const method of ["toString", "constructor", "__proto__", "missing"]) {
    let answered = false;
    expect(listener(msg(method), { id: "ext-1" }, () => (answered = true))).toBeUndefined();
    expect(answered).toBe(false);
  }
  // Another service's call, and an RPC message meant for the background, are not this service's business.
  expect(listener(msg("title", "other"), { id: "ext-1" }, () => {})).toBeUndefined();
  expect(listener({ __extkitRpc: true, service: "page", method: "title", args: [] }, { id: "ext-1" }, () => {})).toBeUndefined();
});

test("a call can be given a time limit, and says why it failed: timeout, a target that is gone, or the service itself", async () => {
  const tab = fakeTab([
    { frameId: 0, parentFrameId: -1, url: "https://a.test/", documentId: "D0" },
    { frameId: 1, parentFrameId: 0, url: "https://slow.test/", documentId: "D1" },
  ]);
  registerIn(tab, 0, "page", { title: () => "top", fail: () => { throw new Error("nope"); } });
  // A frame whose listener takes the message and never answers.
  tab.runtimeFor(1).onMessage.addListener(() => true);
  const page = createRelayClient<PageApi>("page");
  const outcomes = await page.toFrames(3, { timeoutMs: 30 }).title();
  expect(outcomes.map((o) => (o.status === "rejected" ? o.kind : "ok"))).toEqual(["ok", "timeout"]);
  const slow = page.to({ tabId: 3, frameId: 1, timeoutMs: 30 }).title();
  await expect(slow).rejects.toMatchObject({ name: "RelayError", kind: "timeout", message: expect.stringContaining("within 30 ms") });
  // A frame that does not exist: the browser refuses, and that is a target that is gone.
  await expect(page.to({ tabId: 3, frameId: 9 }).title()).rejects.toMatchObject({ kind: "target-gone" });
  await expect(page.to({ tabId: 3 }).fail()).rejects.toMatchObject({ kind: "remote", message: "nope" });
  // Any other refusal from the browser is a delivery failure.
  g.chrome = { ...tab.background, tabs: { sendMessage: () => Promise.reject(new Error("Extension context invalidated.")) } };
  await expect(page.to({ tabId: 3 }).title()).rejects.toMatchObject({ kind: "delivery" });
});

test("documents can be chosen by id", async () => {
  const tab = fakeTab([
    { frameId: 0, parentFrameId: -1, url: "https://a.test/", documentId: "D0" },
    { frameId: 1, parentFrameId: 0, url: "https://b.test/", documentId: "D1" },
    { frameId: 2, parentFrameId: 0, url: "https://c.test/" },
  ]);
  registerIn(tab, 0, "page", { title: () => "top" });
  registerIn(tab, 1, "page", { title: () => "one" });
  const outcomes = await createRelayClient<PageApi>("page").toFrames(5, { documentIds: ["D1", "gone"] }).title();
  expect(outcomes.map((o) => o.frameId)).toEqual([1]);
});
