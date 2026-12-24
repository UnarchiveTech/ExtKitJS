import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser } from "../src/runtime/browser-api";

const g = globalThis as unknown as Record<string, unknown>;
const saved = { browser: g["browser"], chrome: g["chrome"] };

beforeEach(() => {
  delete g["browser"];
  delete g["chrome"];
});
afterEach(() => {
  if (saved.browser === undefined) delete g["browser"];
  else g["browser"] = saved.browser;
  if (saved.chrome === undefined) delete g["chrome"];
  else g["chrome"] = saved.chrome;
});

test("without any extension API the wrapper returns undefined", () => {
  expect((browser as unknown as Record<string, unknown>)["runtime"]).toBeUndefined();
});

test("a native browser namespace is passed through untouched", () => {
  const runtime = { id: "native" };
  g["browser"] = { runtime };
  expect((browser as unknown as { runtime: unknown }).runtime).toBe(runtime);
});

test("chrome callback APIs become promises that resolve with one value or an array", async () => {
  g["chrome"] = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get: (_k: string, cb: (v: unknown) => void) => cb({ a: 1 }),
        many: (cb: (a: number, b: number) => void) => cb(1, 2),
      },
    },
  };
  const api = browser as unknown as { storage: { local: { get(k: string): Promise<unknown>; many(): Promise<unknown> } } };
  expect(await api.storage.local.get("a")).toEqual({ a: 1 });
  expect(await api.storage.local.many()).toEqual([1, 2]);
});

test("chrome.runtime.lastError rejects the promise", async () => {
  const chrome: Record<string, any> = { runtime: { lastError: undefined } };
  chrome["tabs"] = {
    query: (_q: unknown, cb: () => void) => {
      chrome["runtime"].lastError = { message: "No tab" };
      cb();
    },
  };
  g["chrome"] = chrome;
  await expect((browser as unknown as { tabs: { query(q: object): Promise<unknown> } }).tabs.query({})).rejects.toThrow("No tab");
});

test("calls that already pass a callback, sync getters and event methods are not turned into promises", () => {
  const calls: unknown[][] = [];
  g["chrome"] = {
    runtime: {
      lastError: undefined,
      getURL: (p: string) => `chrome-extension://id/${p}`,
      getManifest: () => ({ name: "n" }),
      send: (m: string, cb: (r: string) => void) => {
        calls.push([m]);
        cb(`re:${m}`);
      },
      onMessage: { addListener: (fn: unknown) => calls.push(["added", fn]) },
    },
  };
  const rt = (browser as unknown as { runtime: any }).runtime;
  expect(rt.getURL("a.html")).toBe("chrome-extension://id/a.html");
  expect(rt.getManifest()).toEqual({ name: "n" });
  let seen = "";
  rt.send("x", (r: string) => (seen = r));
  expect(seen).toBe("re:x");
  const listener = () => {};
  rt.onMessage.addListener(listener);
  expect(calls.at(-1)).toEqual(["added", listener]);
});

test("a function that returns a value or promise itself is returned as is, not wrapped a second time", async () => {
  g["chrome"] = { runtime: { lastError: undefined, native: () => Promise.resolve("direct"), sync: () => 7 } };
  const rt = (browser as unknown as { runtime: any }).runtime;
  expect(await rt.native()).toBe("direct");
  expect(rt.sync()).toBe(7);
});

test("no callback is appended to sync getters, event methods or calls that already end in one", () => {
  const removed: string[] = [];
  g["chrome"] = {
    runtime: {
      lastError: undefined,
      getURL: (...a: unknown[]) => (a.length === 1 ? "ok" : "callback appended"),
      getManifest: (...a: unknown[]) => (a.length === 0 ? "ok" : "callback appended"),
      connect: (...a: unknown[]) => (a.length === 0 ? "ok" : "callback appended"),
      argc: (...a: unknown[]) => a.length,
    },
    declarativeContent: { onPageChanged: { removeRules: () => void removed.push("removed") } },
  };
  const rt = (browser as unknown as { runtime: any }).runtime;
  expect(rt.getURL("p")).toBe("ok");
  expect(rt.getManifest()).toBe("ok");
  expect(rt.connect()).toBe("ok");
  expect(rt.argc("a", () => {})).toBe(2);
  const event = (browser as unknown as { declarativeContent: { onPageChanged: { removeRules(): unknown } } }).declarativeContent.onPageChanged;
  expect(event.removeRules()).toBeUndefined();
  expect(removed).toEqual(["removed"]);
});

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function bundle(source: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-pure-"));
  roots.push(root);
  const entry = join(root, "entry.ts");
  await Bun.write(entry, source);
  const result = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife", minify: true });
  return result.outputs[0]!.text();
}

test("a content script that never uses `browser` ships without the proxy, one that does keeps it", async () => {
  const client = join(import.meta.dir, "..", "src", "client.ts");
  const unused = await bundle(`import { defineContentScript } from ${JSON.stringify(client)};\nexport default defineContentScript({ matches: ["https://a.test/*"], main() { document.title = "x"; } });\n`);
  expect(unused).not.toContain("Proxy");
  // Bun inlines a ~4.5 KB node:path shim into browser bundles that import it (oven-sh/bun#49982). The content script runtime
  // must never pull node:path in; if it does, this catches it before it ships in every content script.
  expect(unused).not.toContain("isAbsolute");
  expect(unused).not.toContain("dirname");
  expect(unused.length).toBeLessThan(3000);
  const used = await bundle(`import { browser } from ${JSON.stringify(client)};\nbrowser.runtime;\n`);
  expect(used).toContain("Proxy");
});
