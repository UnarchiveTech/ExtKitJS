import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extraCandidates, localizeManifest, manifestDir, median, popupPath, summarize, type Sample } from "../bench/runtime.bench";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

test("median handles odd, even and unsorted input", () => {
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 3, 2])).toBe(2.5);
  expect(median([7])).toBe(7);
});

test("localizeManifest points every content script and host at the local page without mutating the input", () => {
  const input = {
    content_scripts: [{ matches: ["https://example.com/*"], js: ["a.js"] }, { matches: ["https://x.test/*"], js: ["b.js"] }],
    host_permissions: ["https://example.com/*", "https://x.test/*"],
    permissions: ["storage", "https://example.com/*", "tabs"],
  };
  const before = JSON.stringify(input);
  const out = localizeManifest(input);
  expect(out.content_scripts.map((c: any) => c.matches)).toEqual([["http://localhost/*"], ["http://localhost/*"]]);
  expect(out.host_permissions).toEqual(["http://localhost/*"]);
  expect(out.permissions).toEqual(["storage", "tabs"]);
  expect(out.content_scripts[0].js).toEqual(["a.js"]);
  expect(JSON.stringify(input)).toBe(before);
  expect(localizeManifest({ name: "n" })).toEqual({ name: "n" });
});

test("popupPath reads MV3 action and MV2 browser_action", () => {
  expect(popupPath({ action: { default_popup: "popup.html" } })).toBe("popup.html");
  expect(popupPath({ browser_action: { default_popup: "p/index.html" } })).toBe("p/index.html");
  expect(popupPath({ action: {} })).toBeUndefined();
});

test("manifestDir finds the manifest in the output dir or its chrome-mv3 child", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-rt-test-"));
  roots.push(root);
  await mkdir(join(root, "a"), { recursive: true });
  await mkdir(join(root, "b", "chrome-mv3"), { recursive: true });
  await Bun.write(join(root, "a", "manifest.json"), "{}");
  await Bun.write(join(root, "b", "chrome-mv3", "manifest.json"), "{}");
  expect(manifestDir(join(root, "a"))).toBe(join(root, "a"));
  expect(manifestDir(join(root, "b"))).toBe(join(root, "b", "chrome-mv3"));
  expect(manifestDir(join(root, "missing"))).toBeUndefined();
});

test("summarize takes medians, counts injected runs and leaves missing popup data undefined", () => {
  const base: Sample = { contentRan: true, domContentLoadedMs: 1, loadEventMs: 10, taskMs: 5, scriptMs: 1, layoutMs: 0, styleMs: 0, heapKb: 100 };
  const row = summarize("x", [
    { ...base, loadEventMs: 30, popupLoadMs: 9 },
    { ...base, loadEventMs: 10, contentRan: false },
    { ...base, loadEventMs: 20, popupLoadMs: 11 },
  ], 2);
  expect(row.load).toBe(20);
  expect(row.injected).toBe("2/3");
  expect(row.popupLoad).toBe(10);
  expect(row.wake).toBeUndefined();
  expect(row.contentKb).toBe(2);
});

test("the React panel sources are identical in every fixture that builds them", async () => {
  const dir = (name: string) => join(import.meta.dir, "..", "bench", name, "panel");
  for (const file of ["App.tsx", "mount.tsx", "panel.css"]) {
    expect(await Bun.file(join(dir("fixture-plasmo-ui"), file)).text()).toBe(await Bun.file(join(dir("fixture-ui"), file)).text());
  }
});

test("every fixture's content script calls main through defineContentScript, so it really runs in extkit", async () => {
  const wxt = await Bun.file(join(import.meta.dir, "..", "bench", "fixture", "entrypoints", "content", "index.ts")).text();
  const ui = await Bun.file(join(import.meta.dir, "..", "bench", "fixture-ui", "entrypoints", "content", "index.tsx")).text();
  for (const source of [wxt, ui]) {
    expect(source).toContain('import { defineContentScript } from "#imports"');
    expect(source).toMatch(/export default defineContentScript\(\{/);
  }
});

test("RUNTIME_EXTRA entries become candidates, with :panel marking the React panel", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-rt-extra-"));
  roots.push(root);
  await Bun.write(join(root, "one", "manifest.json"), "{}");
  await Bun.write(join(root, "two", "chrome-mv3", "manifest.json"), "{}");
  const list = extraCandidates(`a variant:panel=${join(root, "one")},plain=${join(root, "two")},gone=${join(root, "none")}`);
  expect(list).toEqual([
    { name: "a variant", dir: join(root, "one"), panel: true },
    { name: "plain", dir: join(root, "two", "chrome-mv3"), panel: false },
    { name: "gone", dir: undefined, panel: false },
  ]);
  expect(extraCandidates(undefined)).toEqual([]);
  expect(extraCandidates("")).toEqual([]);
});
