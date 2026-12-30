import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { diffManifests, dirStats, median } from "../bench/case-study-lib";

const TMP = join(import.meta.dir, ".tmp-case-study-lib");
beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(join(TMP, "a", "b"), { recursive: true });
  await Bun.write(join(TMP, "x.js"), "12345");
  await Bun.write(join(TMP, "a", "y.css"), "123");
  await Bun.write(join(TMP, "a", "b", "z.png"), "12");
  await Bun.write(join(TMP, "x.js.map"), "ignored");
  await Bun.write(join(TMP, ".DS_Store"), "ignored");
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

test("dirStats counts files and bytes, skipping source maps and .DS_Store; a missing folder is empty", () => {
  expect(dirStats(TMP)).toEqual({ files: 3, bytes: 10 });
  expect(dirStats(join(TMP, "nope"))).toEqual({ files: 0, bytes: 0 });
});

test("median of odd and even lists, without reordering the input", () => {
  const xs = [5, 1, 3];
  expect(median(xs)).toBe(3);
  expect(xs).toEqual([5, 1, 3]);
  expect(median([4, 1, 3, 2])).toBe(2.5);
});

test("diffManifests reports missing, added and changed keys, and compares permissions and match patterns as sets", () => {
  const original = {
    name: "A",
    version: "1",
    icons: { "16": "i.png" },
    permissions: ["storage", "tabs"],
    host_permissions: ["https://a/*"],
    content_scripts: [{ matches: ["https://b/*", "https://a/*"], js: ["a.js"] }],
  };
  const same = diffManifests(original, { ...original, permissions: ["tabs", "storage"], content_scripts: [{ matches: ["https://a/*", "https://b/*"], js: ["z.js"] }] });
  expect(same.missing).toEqual([]);
  expect(same.added).toEqual([]);
  expect(same.changed).toEqual(["content_scripts", "permissions"]);
  expect(same.permissionsEqual).toBe(true);
  expect(same.matchesEqual).toBe(true);

  const { icons: _i, ...rest } = original;
  const diff = diffManifests(original, { ...rest, background: {}, permissions: ["storage"], content_scripts: [{ matches: ["https://c/*"] }] });
  expect(diff.missing).toEqual(["icons"]);
  expect(diff.added).toEqual(["background"]);
  expect(diff.permissionsEqual).toBe(false);
  expect(diff.matchesEqual).toBe(false);
  expect(diffManifests({ host_permissions: ["x"] }, {}).permissionsEqual).toBe(false);
  expect(diffManifests({}, {})).toEqual({ missing: [], added: [], changed: [], permissionsEqual: true, matchesEqual: true });
});

test("the case-studies page shows exactly the numbers in bench/case-studies.json", async () => {
  const root = join(import.meta.dir, "..");
  const data = JSON.parse(await Bun.file(join(root, "bench", "case-studies.json")).text()) as {
    results: Array<{
      id: string;
      original?: { coldMs: number[]; stats: { files: number; bytes: number } };
      extkit?: { coldMs: number[]; stats: { files: number; bytes: number } };
    }>;
  };
  const page = await Bun.file(join(root, "docs/docs/guide/case-studies.md")).text();
  const measured = data.results.filter((r) => r.original?.coldMs.length && r.extkit?.coldMs.length);
  expect(measured.length).toBe(39);
  const ratios: number[] = [];
  for (const r of measured) {
    const o = median(r.original!.coldMs);
    const e = median(r.extkit!.coldMs);
    ratios.push(o / e);
    const kb = (b: number) => (b / 1024).toFixed(0);
    const row = `| ${r.id} | ${Math.round(o)} ms | ${Math.round(e)} ms | ${(o / e).toFixed(1)}× | ${r.original!.stats.files} / ${r.extkit!.stats.files} | ${kb(r.original!.stats.bytes)} / ${kb(r.extkit!.stats.bytes)} KB |`;
    expect(page, r.id).toContain(row);
  }
  expect(page).toContain(`${Math.min(...ratios).toFixed(1)}× to ${Math.max(...ratios).toFixed(1)}× faster (median ${median(ratios).toFixed(1)}×)`);
});

test("the new pages are in the sidebar, and their relative links resolve", async () => {
  const root = join(import.meta.dir, "..");
  const nav = await Bun.file(join(root, "docs/bunpress.config.ts")).text();
  for (const page of ["case-studies", "why-not-wxt", "why-not-plasmo", "why-not-extensionjs", "why-not-crxjs"]) {
    const file = join(root, "docs/docs/guide", `${page}.md`);
    expect(nav).toContain(`/guide/${page}"`);
    const text = await Bun.file(file).text();
    for (const [, rel] of text.matchAll(/\]\((\.{1,2}\/[^)#]+\.md)/g)) {
      expect(await Bun.file(join(file, "..", rel!)).exists(), `${page} -> ${rel}`).toBe(true);
    }
  }
});
