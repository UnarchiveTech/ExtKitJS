/**
 * Real-Firefox check of the extension's background in `launchTestExtension`: `serviceWorker.evaluate` runs in the background page, and `ext.route`
 * answers the `fetch` calls it makes. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

/** The extension API as the functions below use it: they run in the background page, not in this test. */
declare const chrome: { runtime: { getManifest(): { name: string } }; storage: { local: { set(items: object): Promise<void>; get(): Promise<object> } } };

const enabled = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function project(withBackground = true): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-ffbg-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "ffbg-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "Background probe", version: "0.1.0", description: "Probe", permissions: ["storage"], host_permissions: ["https://api.example.test/*", "http://127.0.0.1/*"], browser_specific_settings: { gecko: { id: "ffbg@extkit.test", data_collection_permissions: { required: ["none"] } } } } };\n`,
  );
  if (withBackground) {
    await Bun.write(
      join(root, "entrypoints", "background.ts"),
      `(globalThis as any).counter = 41;
(globalThis as any).bump = () => ++(globalThis as any).counter;
(globalThis as any).load = async (url: string, init?: RequestInit) => {
  try { const r = await fetch(url, init); return r.status + " " + (await r.text()); } catch (e) { return "ERROR " + (e as Error).message; }
};
`,
    );
  } else {
    await Bun.write(join(root, "entrypoints", "popup", "main.ts"), `console.log("popup");\n`);
  }
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>Probe</title></head><body><p id="t">ready</p></body></html>\n`);
  return root;
}

const firefox = enabled && findBrowserExecutable("firefox") ? test : test.skip;

firefox("Firefox: serviceWorker.evaluate runs in the background page with its variables, functions and APIs", async () => {
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  const ext = await launchTestExtension({ rootDir: await project(), browser: "firefox" });
  try {
    const sw = ext.serviceWorker;
    expect(await sw.evaluate(() => (globalThis as unknown as { counter: number }).counter)).toBe(41);
    expect(await sw.evaluate("counter + 1")).toBe(42); // a bare name is the background's own
    expect(await sw.evaluate(() => (globalThis as unknown as { bump(): number }).bump())).toBe(42);
    expect(await sw.evaluate(() => { (globalThis as unknown as { counter: number }).counter = 100; return (globalThis as unknown as { counter: number }).counter; })).toBe(100);
    expect(await sw.evaluate("counter")).toBe(100);
    expect(await sw.evaluate((a: number, b: number) => (globalThis as unknown as { counter: number }).counter + a + b, 1, 2)).toBe(103);
    expect(await sw.evaluate(async () => { await new Promise((r) => setTimeout(r, 30)); return "late"; })).toBe("late");
    expect(await sw.evaluate(() => chrome.runtime.getManifest().name)).toBe("Background probe");
    expect(await sw.evaluate(async () => { await chrome.storage.local.set({ k: [1, { a: 2 }] }); return chrome.storage.local.get(); })).toEqual({ k: [1, { a: 2 }] });
    expect(await ext.storage.get()).toEqual({ k: [1, { a: 2 }] }); // the same storage the test helper reads
    await expect(sw.evaluate(() => { throw new Error("boom in the background"); })).rejects.toThrow("boom in the background");
  } finally {
    delete process.env.MOZ_HEADLESS;
    await ext.close();
  }
}, 120_000);

firefox("Firefox: ext.route answers the background's fetch calls, with the body, abort and continue, and stops when removed", async () => {
  process.env.MOZ_HEADLESS = "1";
  const real = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("real server", { headers: { "access-control-allow-origin": "*" } }) });
  const ext = await launchTestExtension({ rootDir: await project(), browser: "firefox" });
  try {
    const sw = ext.serviceWorker;
    const load = (url: string, init?: object) => sw.evaluate((u: string, i?: object) => (globalThis as unknown as { load(u: string, i?: object): Promise<string> }).load(u, i), url, init);

    expect(await load("https://api.example.test/a")).toStartWith("ERROR"); // no route, no such address
    const mocked = await ext.route("https://api.example.test/*", (request) => ({ status: 201, json: { got: request.method + " " + request.url, body: request.postData ?? null } }));
    expect(await load("https://api.example.test/a")).toBe('201 {"got":"GET https://api.example.test/a","body":null}');
    expect(await load("https://api.example.test/save", { method: "POST", body: "payload" })).toBe('201 {"got":"POST https://api.example.test/save","body":"payload"}');
    expect(mocked.requests.map((r) => r.method + " " + r.url)).toEqual(["GET https://api.example.test/a", "POST https://api.example.test/save"]);

    await ext.route("https://api.example.test/blocked", "abort");
    expect(await load("https://api.example.test/blocked")).toStartWith("ERROR");
    await ext.route(`http://127.0.0.1:${real.port}/*`, "continue");
    expect(await load(`http://127.0.0.1:${real.port}/x`)).toBe("200 real server");

    // A page and the background are answered by the same routes.
    const page = await ext.openPage("popup");
    expect(await page.evaluate<string>(`fetch("https://api.example.test/from-page").then((r) => r.text())`)).toContain("GET https://api.example.test/from-page");
    await page.close();

    await ext.unrouteAll();
    expect(await sw.evaluate("typeof __extkitOriginalFetch")).toBe("undefined"); // the background has its own fetch back
    expect(await load("https://api.example.test/a")).toStartWith("ERROR");
    expect(await load(`http://127.0.0.1:${real.port}/x`)).toBe("200 real server");
  } finally {
    delete process.env.MOZ_HEADLESS;
    await ext.close();
    real.stop(true);
  }
}, 120_000);

firefox("Firefox: an extension with no background page says so, and ext.route still answers its pages", async () => {
  process.env.MOZ_HEADLESS = "1";
  const ext = await launchTestExtension({ rootDir: await project(false), browser: "firefox" });
  try {
    await expect(ext.serviceWorker.evaluate("1")).rejects.toThrow("no background page");
    await ext.route("https://api.example.test/*", { json: { page: true } });
    const page = await ext.openPage("popup");
    expect(await page.evaluate<string>(`fetch("https://api.example.test/x").then((r) => r.text())`)).toBe('{"page":true}');
    await page.close();
  } finally {
    delete process.env.MOZ_HEADLESS;
    await ext.close();
  }
}, 120_000);

firefox("Firefox: the first call after launchTestExtension works, every time, with no wait in between", async () => {
  process.env.MOZ_HEADLESS = "1";
  const root = await project();
  try {
    // A report had it fail in 7 of 12 runs: the install client's session was still ending when the test's own session was started.
    for (let run = 0; run < 4; run++) {
      const ext = await launchTestExtension({ rootDir: root, browser: "firefox" });
      try {
        expect(await ext.serviceWorker.evaluate(() => (globalThis as unknown as { counter: number }).counter)).toBe(41);
        expect((await ext.openPage("popup")).url).toStartWith("moz-extension://");
      } finally {
        await ext.close();
      }
    }
  } finally {
    delete process.env.MOZ_HEADLESS;
  }
}, 180_000);
