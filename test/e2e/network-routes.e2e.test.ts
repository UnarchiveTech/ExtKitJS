/**
 * Real-browser check of `ext.route`, in Chrome and in Firefox. Opt-in (`bun run test:e2e`).
 *
 * The popup page fetches addresses that do not exist (`api.example.test`); the test answers them. Chrome's service worker is covered
 * too. Firefox's WebDriver BiDi does not reach the extension's background page, which the docs say.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const enabled = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-routes-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "routes-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "Routes probe", version: "0.1.0", description: "Probe", host_permissions: ["https://api.example.test/*", "http://127.0.0.1/*"], browser_specific_settings: { gecko: { id: "routes@extkit.test", data_collection_permissions: { required: ["none"] } } } } };\n`,
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>Routes probe</title></head><body><p id="t">ready</p></body></html>\n`);
  return root;
}

/** What a page sees when it fetches: the status and the text, or the error. */
const fetchIn = (url: string, init = "") =>
  `fetch(${JSON.stringify(url)}${init ? ", " + init : ""}).then(async (r) => r.status + " " + (await r.text()), (e) => "ERROR " + e.message)`;

async function check(browser: "chrome" | "firefox") {
  const real = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("real server", { headers: { "access-control-allow-origin": "*" } }) });
  const ext = await launchTestExtension({ rootDir: await project(), browser });
  try {
    const page = await ext.openPage("popup");

    // Without a route the address does not exist.
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/data"))).toStartWith("ERROR");

    // A canned answer: json, status and header.
    const user = await ext.route("https://api.example.test/user", { json: { name: "Ada" }, status: 201, headers: { "x-mock": "yes" } });
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/user"))).toBe('201 {"name":"Ada"}');
    expect(await page.evaluate<string>(`fetch("https://api.example.test/user").then((r) => r.headers.get("x-mock"))`)).toBe("yes");
    expect(user.requests.map((r) => r.method + " " + r.url)).toEqual(["GET https://api.example.test/user", "GET https://api.example.test/user"]);

    // A handler sees the request, and the newest route wins; returning nothing passes to the one before.
    await ext.route({ url: "https://api.example.test/*", method: "POST" }, (request) => ({ status: 202, body: "got " + request.method + " " + request.headers["content-type"] + (request.postData ? " " + request.postData : "") }));
    // (the body of a request is given in Chrome only)
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/save", `{ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ n: 1 }) }`))).toBe(
      browser === "chrome" ? '202 got POST application/json {"n":1}' : "202 got POST application/json",
    );
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/user"))).toBe('201 {"name":"Ada"}'); // a GET: the POST route passes

    // Abort, and continue to the real network.
    await ext.route("https://api.example.test/blocked", "abort");
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/blocked"))).toStartWith("ERROR");
    await ext.route(`http://127.0.0.1:${real.port}/*`, "continue");
    expect(await page.evaluate<string>(fetchIn(`http://127.0.0.1:${real.port}/x`))).toBe("200 real server");

    // A page opened after the routes were set is answered from its first request.
    const second = await ext.openPage("popup");
    expect(await second.evaluate<string>(fetchIn("https://api.example.test/user"))).toBe('201 {"name":"Ada"}');
    await second.close();

    // unroute stops one route, unrouteAll the rest.
    user.unroute();
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/user"))).toStartWith("ERROR");
    await ext.unrouteAll();
    expect(await page.evaluate<string>(fetchIn(`http://127.0.0.1:${real.port}/x`))).toBe("200 real server");
    expect(await page.evaluate<string>(fetchIn("https://api.example.test/save"))).toStartWith("ERROR");
    await page.close();
    return ext;
  } catch (err) {
    await ext.close();
    throw err;
  } finally {
    real.stop(true);
  }
}

const chrome = enabled && findBrowserExecutable("chrome") ? test : test.skip;
const firefox = enabled && findBrowserExecutable("firefox") ? test : test.skip;

chrome("Chrome: ext.route answers requests of pages, and of the service worker", async () => {
  const ext = await check("chrome");
  try {
    // The service worker's requests are answered too.
    await ext.serviceWorker.evaluate("1"); // wakes the worker
    await ext.route("https://api.example.test/from-worker", { json: { from: "mock" } });
    expect(await ext.serviceWorker.evaluate<string>(fetchIn("https://api.example.test/from-worker"))).toBe('200 {"from":"mock"}');
  } finally {
    await ext.close();
  }
}, 120_000);

/** The background's routed fetch answers with the request's address, and a route sees the same default headers, in both browsers. */
async function backgroundAnswer(browser: "chrome" | "firefox") {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-bgroute-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "bgr", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Bgr", version: "0.1.0", description: "d", host_permissions: ["https://api.example.test/*"], browser_specific_settings: { gecko: { id: "bgr@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
  try {
    await ext.serviceWorker.evaluate("1");
    let seen: Record<string, string> = {};
    await ext.route("https://api.example.test/who", (request) => {
      seen = request.headers;
      return { json: { ok: true } };
    });
    const answer = await ext.serviceWorker.evaluate<{ url: string; status: number }>(
      `(async () => { const r = await fetch("https://api.example.test/who", { headers: { "x-test": "1" } }); return { url: r.url, status: r.status }; })()`,
    );
    return { answer, seen };
  } finally {
    await ext.close();
  }
}

chrome("Chrome: a routed answer to the background's fetch has the request's address, and the route sees accept and user-agent", async () => {
  const { answer, seen } = await backgroundAnswer("chrome");
  expect(answer).toEqual({ url: "https://api.example.test/who", status: 200 });
  expect(seen["x-test"]).toBe("1");
  expect(seen.accept).toBeTruthy();
  expect(seen["user-agent"]).toBeTruthy();
}, 120_000);

firefox("Firefox: a routed answer to the background's fetch has the request's address, and the route sees accept and user-agent", async () => {
  const { answer, seen } = await backgroundAnswer("firefox");
  expect(answer).toEqual({ url: "https://api.example.test/who", status: 200 });
  expect(seen["x-test"]).toBe("1");
  expect(seen.accept).toBeTruthy();
  expect(seen["user-agent"]).toBeTruthy();
}, 120_000);

/** What a route can tell about cookies and the referrer of the background's fetch. */
async function leakCheck(browser: "chrome" | "firefox") {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-leak-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "lk", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Lk", version: "0.1.0", description: "d", permissions: ["cookies"], host_permissions: ["https://images.example.test/*"], browser_specific_settings: { gecko: { id: "lk@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
  try {
    await ext.serviceWorker.evaluate("1");
    await ext.serviceWorker.evaluate(`(async () => { const api = globalThis.browser ?? globalThis.chrome; await api.cookies.set({ url: "https://images.example.test/", name: "private-mail-test", value: "1", secure: true }); return 1; })()`);
    const route = await ext.route("https://images.example.test/*", { body: "x" });
    await ext.serviceWorker.evaluate(`(async () => { await fetch("https://images.example.test/leaky.png", { credentials: "include", referrerPolicy: "unsafe-url" }); await fetch("https://images.example.test/clean.png", { credentials: "omit", referrerPolicy: "no-referrer" }); return 1; })()`);
    const byName = (name: string) => route.requests.find((r) => r.url.endsWith(name))!;
    return { leaky: byName("leaky.png"), clean: byName("clean.png") };
  } finally {
    await ext.close();
  }
}

chrome("Chrome: a route sees the referrer policy the extension asked for", async () => {
  const { leaky, clean } = await leakCheck("chrome");
  expect(leaky.referrerPolicy).toBe("unsafe-url");
  expect(clean.referrerPolicy).toBe("no-referrer");
}, 120_000);

firefox("Firefox: a route sees credentials, referrer policy, and the cookie a request with credentials would carry", async () => {
  const { leaky, clean } = await leakCheck("firefox");
  expect(leaky.credentials).toBe("include");
  expect(leaky.referrerPolicy).toBe("unsafe-url");
  expect(leaky.headers.cookie).toBe("private-mail-test=1"); // what the browser would send
  expect(clean.credentials).toBe("omit");
  expect(clean.referrerPolicy).toBe("no-referrer");
  expect(clean.headers.cookie).toBeUndefined(); // nothing is sent without credentials
}, 120_000);

firefox("Firefox: ext.route answers requests of pages", async () => {
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  let ext: Awaited<ReturnType<typeof check>> | undefined;
  try {
    ext = await check("firefox");
  } finally {
    delete process.env.MOZ_HEADLESS;
    await ext?.close();
  }
}, 120_000);

(enabled && findBrowserExecutable("firefox") ? test : test.skip)("firefox: a route on the extension's own files replaces them until it is removed", async () => {
  const root = await project();
  await Bun.write(join(root, "public", "chunks", "a.js"), `window.__chunk = "original";\n`);
  await Bun.write(join(root, "public", "host.html"), `<!doctype html><title>host</title><script src="chunks/a.js"></script>`);
  const ext = await launchTestExtension({ rootDir: root, browser: "firefox", headless: true });
  try {
    const page = await ext.openPage("host.html");
    const chunk = () => page.evaluate<string | undefined>(() => (window as unknown as { __chunk?: string }).__chunk);
    expect(await chunk()).toBe("original");

    const answered = await ext.route("moz-extension://*/chunks/*.js", { body: `window.__chunk = "mocked";` });
    await page.reload();
    expect(await chunk()).toBe("mocked");
    expect(answered.requests).toEqual([]); // Firefox does not tell a test about these requests

    const blocked = await ext.route(/chunks\/a\.js$/, "abort");
    await page.reload();
    expect(await chunk()).toBeUndefined();
    blocked.unroute();
    await page.reload();
    expect(await chunk()).toBe("mocked"); // the route below is back

    answered.unroute();
    await page.reload();
    expect(await chunk()).toBe("original");

    await expect(ext.route("moz-extension://*/chunks/nothing.js", { body: "x" })).rejects.toThrow("No file of the extension matches");
    await ext.route("moz-extension://*/chunks/a.js", { body: `window.__chunk = "left on";` });
  } finally {
    await ext.close();
  }
  // Closing puts the file back in the build folder.
  expect(await Bun.file(join(root, "dist", "firefox-mv3", "chunks", "a.js")).text().catch(() => "n/a")).not.toContain("left on");
}, 120_000);
