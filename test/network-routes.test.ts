// `ext.route`: which route answers a request, and what the answer is. The browsers' part (stopping a request) is covered in
// test/e2e/network-routes.e2e.test.ts.
import { expect, spyOn, test } from "bun:test";
import { RouteTable, buildResponse, globToRegExp, type RouteRequest } from "../src/testing/network-routes";

const request = (url: string, method = "GET", extra: Partial<RouteRequest> = {}): RouteRequest => ({ url, method, headers: {}, ...extra });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("a glob matches the whole address, * is any text, and the rest is literal", () => {
  const re = globToRegExp("https://api.example.test/v1/*?x=1");
  expect(re.test("https://api.example.test/v1/users/7?x=1")).toBe(true);
  expect(re.test("https://api.example.test/v1/users/7")).toBe(false);
  expect(globToRegExp("https://a.test/file.json").test("https://a.test/fileXjson")).toBe(false); // the dot is a dot
  expect(globToRegExp("*://*.example.test/*").test("http://deep.sub.example.test/a")).toBe(true);
  expect(globToRegExp("https://a.test/(x)+[y]").test("https://a.test/(x)+[y]")).toBe(true);
  expect(globToRegExp("https://a.test/*").test("https://a.test/line\nbreak")).toBe(true); // * also crosses a line break
});

test("a response: status, text, json, bytes, headers and the content type", () => {
  const empty = buildResponse({});
  expect(empty.status).toBe(200);
  expect(empty.body.length).toBe(0);
  expect(empty.headers["content-type"]).toBeUndefined();

  const json = buildResponse({ json: { a: [1, 2] }, status: 201 });
  expect(json.status).toBe(201);
  expect(text(json.body)).toBe('{"a":[1,2]}');
  expect(json.headers["content-type"]).toBe("application/json");

  const body = buildResponse({ body: "plain" });
  expect(body.headers["content-type"]).toBe("text/plain; charset=utf-8");
  expect(buildResponse({ body: "<p>", contentType: "text/html" }).headers["content-type"]).toBe("text/html");
  expect(buildResponse({ body: new Uint8Array([1, 2, 3]) }).body).toEqual(new Uint8Array([1, 2, 3]));

  // body wins over json; a header the test set wins over the defaults, whatever its case
  expect(text(buildResponse({ body: "b", json: { x: 1 } }).body)).toBe("b");
  const own = buildResponse({ json: {}, headers: { "Content-Type": "application/vnd.api+json", "Access-Control-Allow-Origin": "https://mine.test", "X-Custom": "1" } });
  expect(own.headers["content-type"]).toBe("application/vnd.api+json");
  expect(own.headers["access-control-allow-origin"]).toBe("https://mine.test");
  expect(own.headers["x-custom"]).toBe("1");
  expect(buildResponse({ json: {} }).headers["access-control-allow-origin"]).toBe("*");
});

test("no route that matches means the network", async () => {
  const table = new RouteTable();
  expect(await table.decide(request("https://x.test/"))).toEqual({ kind: "continue" });
  table.add("https://other.test/*", { json: {} });
  expect(await table.decide(request("https://x.test/"))).toEqual({ kind: "continue" });
});

test("a pattern can be a glob, a RegExp, or an object with a method; the method is not case sensitive", async () => {
  const table = new RouteTable();
  table.add("https://a.test/*", { body: "glob" });
  table.add(/\/ads\//, { body: "regexp" });
  table.add({ url: "https://b.test/*", method: "post" }, { body: "post only" });
  const answer = async (url: string, method = "GET") => {
    const d = await table.decide(request(url, method));
    return d.kind === "fulfill" ? text(d.body) : d.kind;
  };
  expect(await answer("https://a.test/x")).toBe("glob");
  expect(await answer("https://c.test/ads/banner.js")).toBe("regexp");
  expect(await answer("https://b.test/save", "POST")).toBe("post only");
  expect(await answer("https://b.test/save", "GET")).toBe("continue");
  // a RegExp with the g flag does not remember where it stopped
  const sticky = new RouteTable();
  sticky.add(/api/g, { body: "hit" });
  expect(await sticky.decide(request("https://x.test/api"))).toMatchObject({ kind: "fulfill" });
  expect(await sticky.decide(request("https://x.test/api"))).toMatchObject({ kind: "fulfill" });
});

test("the newest matching route answers, and a handler that returns nothing passes to the one before it", async () => {
  const table = new RouteTable();
  table.add("https://a.test/*", { body: "first" });
  table.add("https://a.test/*", (req) => (req.url.endsWith("/special") ? { body: "second" } : undefined));
  const answer = async (url: string) => {
    const d = await table.decide(request(url));
    return d.kind === "fulfill" ? text(d.body) : d.kind;
  };
  expect(await answer("https://a.test/special")).toBe("second");
  expect(await answer("https://a.test/other")).toBe("first");
});

test("continue, abort and an async handler", async () => {
  const table = new RouteTable();
  table.add("https://a.test/pass", "continue");
  table.add("https://a.test/block", "abort");
  table.add("https://a.test/offline", { abort: "internetdisconnected" });
  table.add("https://a.test/slow", async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { json: { late: true } };
  });
  expect(await table.decide(request("https://a.test/pass"))).toEqual({ kind: "continue" });
  expect(await table.decide(request("https://a.test/block"))).toEqual({ kind: "abort", reason: "failed" });
  expect(await table.decide(request("https://a.test/offline"))).toEqual({ kind: "abort", reason: "internetdisconnected" });
  expect(text(((await table.decide(request("https://a.test/slow"))) as { body: Uint8Array }).body)).toBe('{"late":true}');
});

test("a handler that throws fails the request and says why, instead of hanging the page", async () => {
  const error = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const table = new RouteTable();
    table.add("https://a.test/*", () => {
      throw new Error("boom");
    });
    expect(await table.decide(request("https://a.test/x"))).toEqual({ kind: "abort", reason: "failed" });
    expect(error.mock.calls[0]?.join(" ")).toContain("a route for https://a.test/x threw");
  } finally {
    error.mockRestore();
  }
});

test("a handler gets the request, and a route keeps the requests it answered; unroute stops it", async () => {
  const table = new RouteTable();
  const seen: RouteRequest[] = [];
  const handle = table.add("https://a.test/*", (req) => {
    seen.push(req);
    return { body: "ok" };
  });
  const post = request("https://a.test/save", "POST", { headers: { "content-type": "application/json" }, postData: '{"n":1}' });
  await table.decide(post);
  await table.decide(request("https://nope.test/"));
  expect(seen).toEqual([post]);
  expect(handle.requests).toEqual([post]);
  handle.unroute();
  expect(await table.decide(request("https://a.test/save"))).toEqual({ kind: "continue" });
  handle.unroute(); // twice is harmless
  expect(table.size).toBe(0);
});

test("the table says when the first route is set and when the last one is gone", () => {
  const table = new RouteTable();
  const events: boolean[] = [];
  table.onActiveChange((active) => events.push(active));
  const a = table.add("*", { body: "a" });
  const b = table.add("*", { body: "b" });
  a.unroute();
  expect(events).toEqual([true]);
  b.unroute();
  expect(events).toEqual([true, false]);
  table.add("*", { body: "c" });
  table.clear();
  table.clear();
  expect(events).toEqual([true, false, true, false]);
});
