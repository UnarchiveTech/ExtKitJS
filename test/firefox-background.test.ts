// How code reaches an extension's background in Firefox (src/testing/firefox-background.ts and firefox-background-network.ts). The expressions
// are run here in this process against stand-ins for the extension APIs; the real Firefox run is in test/e2e/firefox-background.e2e.test.ts.
import { afterEach, expect, test } from "bun:test";
import { NO_BACKGROUND, inBackground } from "../src/testing/firefox-background";
import {
  BACKGROUND_FETCH_OVERRIDE,
  BACKGROUND_FETCH_RESTORE,
  BRIDGE_ROUTE_SETUP,
  FirefoxBackgroundMocker,
  backgroundDecision,
} from "../src/testing/firefox-background-network";
import { RouteTable } from "../src/testing/network-routes";

const g = globalThis as Record<string, unknown>;
const realFetch = globalThis.fetch;
afterEach(() => {
  delete g.browser;
  delete g.chrome;
  delete g.window;
  delete g.__extkitOriginalFetch;
  globalThis.fetch = realFetch;
});

/** Compiles an expression the way BiDi does: as a script of its own, not through Function(), which a page's CSP would refuse. */
const run = (expression: string): Promise<unknown> => (0, eval)(expression);

test("inBackground: the background's own variables are the ones the code sees, and an assignment changes them", async () => {
  const background: Record<string, unknown> = { counter: 41, bump() { return ++(background.counter as number); } };
  g.browser = { runtime: { getBackgroundPage: async () => background } };
  expect(await run(inBackground("(() => counter)()"))).toBe(41);
  expect(await run(inBackground("(() => bump())()"))).toBe(42);
  expect(await run(inBackground("(() => { counter = 100; return counter; })()"))).toBe(100);
  expect(background.counter).toBe(100);
  expect(await run(inBackground("(async (a, b) => counter + a + b)(1, 2)"))).toBe(103);
  // a name the background does not have is looked up in the page that runs the code
  g.somethingOfThePage = "page";
  expect(await run(inBackground("(() => somethingOfThePage)()"))).toBe("page");
  delete g.somethingOfThePage;
});

test("inBackground: chrome is used when browser is not there, and an error of the code reaches the caller", async () => {
  g.chrome = { runtime: { getBackgroundPage: async () => ({ value: 7 }) } };
  expect(await run(inBackground("(() => value)()"))).toBe(7);
  await expect(run(inBackground("(() => { throw new Error('boom'); })()"))).rejects.toThrow("boom");
});

test("inBackground: an extension with no background page gets an error that says so", async () => {
  g.browser = { runtime: { getBackgroundPage: async () => null } };
  await expect(run(inBackground("(() => 1)()"))).rejects.toThrow(NO_BACKGROUND);
  expect(NO_BACKGROUND).toContain("no background page");
});

test("the background's fetch: an answer is built into a Response, an abort fails like the network, anything else goes out", async () => {
  const sent: unknown[] = [];
  let decision: unknown;
  const out: string[] = [];
  g.fetch = async (request: Request) => (out.push(request.url), new Response("from the network"));
  // The override assigns to globalThis.fetch itself (the background window); here the background is this process.
  g.browser = { runtime: { getBackgroundPage: async () => globalThis, sendMessage: async (m: { __extkitRoute: unknown }) => (sent.push(m.__extkitRoute), decision) } };
  await run(inBackground(BACKGROUND_FETCH_OVERRIDE));

  decision = { kind: "fulfill", status: 201, headers: { "content-type": "application/json", "x-mock": "1" }, body: Buffer.from('{"a":1}').toString("base64") };
  const answered = await globalThis.fetch("https://api.example.test/user", { method: "POST", body: "payload", headers: { "X-Test": "yes" } });
  expect(answered.status).toBe(201);
  expect(await answered.json()).toEqual({ a: 1 });
  expect(answered.headers.get("x-mock")).toBe("1");
  expect(sent[0]).toEqual({
    url: "https://api.example.test/user",
    method: "POST",
    headers: expect.objectContaining({ "x-test": "yes", accept: "*/*" }),
    postData: "payload",
    credentials: "include",
    referrer: expect.any(String),
    referrerPolicy: expect.any(String),
  });
  expect(answered.url).toBe("https://api.example.test/user"); // like a response that was fetched
  expect(out).toEqual([]); // never reached the network

  decision = { kind: "fulfill", status: 204, headers: {}, body: "" };
  expect((await globalThis.fetch("https://api.example.test/none")).status).toBe(204); // a 204 may not have a body

  decision = { kind: "abort" };
  await expect(globalThis.fetch("https://api.example.test/blocked")).rejects.toThrow("NetworkError");

  decision = { kind: "continue" };
  expect(await (await globalThis.fetch("https://api.example.test/pass")).text()).toBe("from the network");
  decision = undefined;
  expect(await (await globalThis.fetch("https://api.example.test/nobody")).text()).toBe("from the network");
  expect(out).toEqual(["https://api.example.test/pass", "https://api.example.test/nobody"]);

  const before = sent.length;
  await globalThis.fetch("moz-extension://x/file.json");
  expect(sent.length).toBe(before); // only http and https are asked about

  // restoring puts the original back
  await run(inBackground(BACKGROUND_FETCH_RESTORE));
  expect(g.__extkitOriginalFetch).toBeUndefined();
  decision = { kind: "abort" };
  expect(await (await globalThis.fetch("https://api.example.test/after")).text()).toBe("from the network");
});

test("the extension page: a request from the background is held until the test answers it, and unanswered ones are released", async () => {
  const listeners: Array<(m: unknown) => unknown> = [];
  g.window = g;
  g.browser = { runtime: { onMessage: { addListener: (fn: (m: unknown) => unknown) => void listeners.push(fn) } } };
  await run(BRIDGE_ROUTE_SETUP);
  await run(BRIDGE_ROUTE_SETUP); // twice is harmless
  expect(listeners).toHaveLength(1);
  const route = g.__extkitRoute as { take(): Array<{ id: number; request: unknown }>; answer(id: number, d: unknown): void; releaseAll(): void };
  expect(listeners[0]!({ unrelated: true })).toBeUndefined(); // other messages are left to the extension

  const first = listeners[0]!({ __extkitRoute: { url: "https://a.test/1" } }) as Promise<unknown>;
  const second = listeners[0]!({ __extkitRoute: { url: "https://a.test/2" } }) as Promise<unknown>;
  const taken = route.take();
  expect(taken.map((t) => t.request)).toEqual([{ url: "https://a.test/1" }, { url: "https://a.test/2" }]);
  expect(route.take()).toEqual([]);
  route.answer(taken[1]!.id, { kind: "abort" });
  expect(await second).toEqual({ kind: "abort" });
  route.releaseAll();
  expect(await first).toEqual({ kind: "continue" });
  delete g.__extkitRoute;
});

test("what the background is told: the answer with the body as base64, or just the kind", () => {
  expect(backgroundDecision({ kind: "fulfill", status: 200, headers: { a: "b" }, body: new TextEncoder().encode("hi") })).toEqual({ kind: "fulfill", status: 200, headers: { a: "b" }, body: "aGk=" });
  expect(backgroundDecision({ kind: "abort", reason: "failed" })).toEqual({ kind: "abort" });
  expect(backgroundDecision({ kind: "continue" })).toEqual({ kind: "continue" });
});

test("the mocker answers what the background asked, using the routes, and is idle when the extension has no background", async () => {
  const routes = new RouteTable();
  routes.add("https://api.example.test/*", { json: { ok: true }, status: 202 });
  const log: string[] = [];
  let asked = [{ id: 1, request: { url: "https://api.example.test/x", method: "GET", headers: {} } }];
  const bridge = async (expression: string): Promise<unknown> => {
    if (expression.includes("take()")) return asked.splice(0);
    if (expression.includes("answer(")) log.push(expression);
    if (expression.includes("typeof globalThis.__extkitOriginalFetch")) return "function";
    return true;
  };
  const mocker = new FirefoxBackgroundMocker(bridge, routes, 5);
  expect(await mocker.enable()).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await mocker.disable();
  expect(log).toHaveLength(1);
  expect(log[0]).toContain("window.__extkitRoute.answer(1, ");
  expect(log[0]).toContain('"status":202');

  const none = new FirefoxBackgroundMocker(async (expression) => {
    if (expression.includes("getBackgroundPage")) throw new Error(NO_BACKGROUND);
    return true;
  }, routes, 5);
  expect(await none.enable()).toBe(false);
  asked = [];
});
