import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareBuildOutputs } from "../src/quality/parity";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function build(contentScripts: unknown[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-parity-"));
  dirs.push(dir);
  await Bun.write(
    join(dir, "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "P", version: "1.0.0", content_scripts: contentScripts }),
  );
  return dir;
}

const one = { matches: ["https://a.com/*", "https://b.com/*"], js: ["one.js"] };
const two = { matches: ["https://c.com/*"], js: ["two.js"], world: "MAIN" };

test("parity ignores the order of content scripts and of their matches", async () => {
  const a = await build([one, two]);
  const b = await build([two, { ...one, matches: ["https://b.com/*", "https://a.com/*"] }]);
  const report = await compareBuildOutputs(a, b);
  expect(report.contentScripts.scopeDiffs).toEqual([]);
});

test("parity still reports a real difference in a content script", async () => {
  const a = await build([one, two]);
  const b = await build([two, { ...one, run_at: "document_start" }]);
  const report = await compareBuildOutputs(a, b);
  expect(report.contentScripts.scopeDiffs.map((d) => d.field)).toContain("run_at");
});

test("files that only moved or got another hash are paired, not reported as missing", async () => {
  const { pairMovedFiles } = await import("../src/quality/parity");
  const r = pairMovedFiles(
    ["popup.html", "assets/popup-CLEPphX6.css", "background.js", "only-here.png"],
    ["popup/index.html", "chunks/index-205mneb3.css", "background.js2", "extra/other.svg"],
  );
  expect(r.movedFiles).toEqual([
    { expected: "assets/popup-CLEPphX6.css", actual: "chunks/index-205mneb3.css" },
    { expected: "popup.html", actual: "popup/index.html" },
  ]);
  expect(r.onlyInExpected).toEqual(["background.js", "only-here.png"]);
  expect(r.onlyInActual).toEqual(["background.js2", "extra/other.svg"]);
});

test("parity lists the files that account for the size difference, biggest first", async () => {
  const exp = await mkdtemp(join(tmpdir(), "extkit-size-exp-"));
  const act = await mkdtemp(join(tmpdir(), "extkit-size-act-"));
  try {
    const manifest = JSON.stringify({ manifest_version: 3, name: "x", version: "1" });
    for (const d of [exp, act]) await Bun.write(join(d, "manifest.json"), manifest);
    await Bun.write(join(exp, "same.js"), "a".repeat(100));
    await Bun.write(join(act, "same.js"), "a".repeat(100));
    await Bun.write(join(exp, "shared.js"), "a".repeat(1000));
    await Bun.write(join(act, "shared.js"), "a".repeat(5000));
    await Bun.write(join(act, "extra.js"), "b".repeat(20000));
    const report = await compareBuildOutputs(exp, act);
    expect(report.sizeDiffs.map((d) => d.file)).toEqual(["extra.js", "shared.js"]);
    expect(report.sizeDiffs[0]).toMatchObject({ expectedBytes: 0, actualBytes: 20000, deltaBytes: 20000 });
    expect(report.sizeDiffs[1]).toMatchObject({ deltaBytes: 4000 });
  } finally {
    await rm(exp, { recursive: true, force: true });
    await rm(act, { recursive: true, force: true });
  }
});

test("parity --why splits the size difference by package from the source maps", async () => {
  const { explainSizeByPackage } = await import("../src/quality/parity");
  const exp = await mkdtemp(join(tmpdir(), "extkit-why-exp-"));
  const act = await mkdtemp(join(tmpdir(), "extkit-why-act-"));
  try {
    const map = (sources: Record<string, string>) =>
      JSON.stringify({ version: 3, sources: Object.keys(sources), sourcesContent: Object.values(sources), mappings: "" });
    await Bun.write(join(exp, "app.js.map"), map({ "../src/main.ts": "a".repeat(100), "../node_modules/dayjs/index.js": "b".repeat(2000) }));
    await Bun.write(join(act, "app.js.map"), map({ "../src/main.ts": "a".repeat(100), "../node_modules/moment/moment.js": "c".repeat(60000), "../node_modules/dayjs/index.js": "b".repeat(2000) }));
    const why = await explainSizeByPackage(exp, act);
    expect(why.available).toBe(true);
    expect(why.rows).toHaveLength(1);
    expect(why.rows[0]).toMatchObject({ name: "moment", expectedBytes: 0, actualBytes: 60000, deltaBytes: 60000 });
    // No maps on one side: it says how to get them instead of guessing.
    const none = await mkdtemp(join(tmpdir(), "extkit-why-none-"));
    try {
      const missing = await explainSizeByPackage(none, act);
      expect(missing.available).toBe(false);
      expect(missing.note).toContain("source maps");
    } finally {
      await rm(none, { recursive: true, force: true });
    }
  } finally {
    await rm(exp, { recursive: true, force: true });
    await rm(act, { recursive: true, force: true });
  }
});

test("outputBytesBySource counts what each source adds to the output, not the size of its file", async () => {
  const { outputBytesBySource } = await import("../src/quality/parity");
  // 20 generated characters: [0,5) from source 0, [5,12) from source 1, [12,20) from source 0 again.
  // Segments: col 0 src 0 | col 5 src +1 | col 12 src -1 (each: genCol delta, srcDelta, lineDelta, colDelta).
  const seg = (...n: number[]) => n.map((v) => { let x = v < 0 ? ((-v) << 1) | 1 : v << 1; let s = ""; do { let d = x & 31; x >>>= 5; if (x) d |= 32; s += "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[d]; } while (x); return s; }).join("");
  const mappings = [seg(0, 0, 0, 0), seg(5, 1, 0, 0), seg(7, -1, 0, 0)].join(",");
  const bytes = outputBytesBySource(mappings, "x".repeat(20));
  expect(bytes.get(0)).toBe(5 + 8);
  expect(bytes.get(1)).toBe(7);
});

test("parity --why shows output that no mapping points at, so the rows add up to the script size", async () => {
  const { explainSizeByPackage } = await import("../src/quality/parity");
  const exp = await mkdtemp(join(tmpdir(), "extkit-why2-exp-"));
  const act = await mkdtemp(join(tmpdir(), "extkit-why2-act-"));
  try {
    // The first line is mapped to source 0; the second line has no mapping.
    const map = (sources: string[], mappings: string) => JSON.stringify({ version: 3, sources, mappings });
    await Bun.write(join(exp, "a.js"), "x".repeat(10) + "\n" + "z".repeat(9));
    await Bun.write(join(exp, "a.js.map"), map(["../node_modules/lib/i.js"], "AAAA"));
    // The same script with a longer unmapped second line: only the unmapped part grew.
    await Bun.write(join(act, "a.js"), "x".repeat(10) + "\n" + "z".repeat(19));
    await Bun.write(join(act, "a.js.map"), map(["../node_modules/lib/i.js"], "AAAA"));
    // A css map next to it is not counted as script bytes.
    await Bun.write(join(act, "a.css"), "y".repeat(500));
    await Bun.write(join(act, "a.css.map"), map(["../src/a.css"], "AAAA"));
    const why = await explainSizeByPackage(exp, act);
    expect(why.expectedScriptBytes).toBe(20);
    expect(why.actualScriptBytes).toBe(30);
    expect(why.rows).toEqual([{ name: "(not mapped to a source)", expectedBytes: 10, actualBytes: 20, deltaBytes: 10 }]);
  } finally {
    await rm(exp, { recursive: true, force: true });
    await rm(act, { recursive: true, force: true });
  }
});

test("a default spelled out is not a difference; a real one in match_about_blank or all_frames is", async () => {
  const a = await build([one]);
  const same = await build([{ ...one, run_at: "document_idle", all_frames: false, world: "ISOLATED", match_about_blank: false }]);
  expect((await compareBuildOutputs(a, same)).contentScripts.scopeDiffs).toEqual([]);
  const other = await build([{ ...one, all_frames: true, match_about_blank: true }]);
  const fields = (await compareBuildOutputs(a, other)).contentScripts.scopeDiffs.map((d) => d.field);
  expect(fields).toContain("all_frames");
  expect(fields).toContain("match_about_blank");
});

test("optional permissions are compared", async () => {
  const withManifest = async (extra: Record<string, unknown>) => {
    const dir = await mkdtemp(join(tmpdir(), "extkit-parity-"));
    dirs.push(dir);
    await Bun.write(join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "P", version: "1.0.0", ...extra }));
    return dir;
  };
  const a = await withManifest({ optional_permissions: ["tabs"], optional_host_permissions: ["https://a.com/*"] });
  const b = await withManifest({ permissions: ["tabs"] });
  const report = await compareBuildOutputs(a, b);
  expect(report.permissions.added).toEqual(["tabs"]);
  expect(report.permissions.removed).toEqual(["(optional) tabs"]);
  expect(report.hostPermissions.removed).toEqual(["(optional) https://a.com/*"]);
});

test("parity --why folds the packages beyond the first twelve into one row, and counts bytes not characters", async () => {
  const { explainSizeByPackage } = await import("../src/quality/parity");
  const exp = await mkdtemp(join(tmpdir(), "extkit-why3-exp-"));
  const act = await mkdtemp(join(tmpdir(), "extkit-why3-act-"));
  try {
    // 15 packages, one line each; 14 are 1 byte bigger on the actual side (the first is equal); "é" is two bytes.
    const lines = (n: number, pad: number) => Array.from({ length: n }, (_, i) => "x".repeat(pad + (i === 0 ? 1 : 0)) + "é").join("\n");
    const sources = Array.from({ length: 15 }, (_, i) => `../node_modules/pkg${i}/i.js`);
    // Each line maps to the next source: one segment per line, source index +1 each time.
    const mappings = Array.from({ length: 15 }, (_, i) => (i === 0 ? "AAAA" : "ACAA")).join(";");
    const map = JSON.stringify({ version: 3, sources, mappings });
    await Bun.write(join(exp, "a.js"), lines(15, 4));
    await Bun.write(join(exp, "a.js.map"), map);
    await Bun.write(join(act, "a.js"), Array.from({ length: 15 }, () => "x".repeat(5) + "é").join("\n"));
    await Bun.write(join(act, "a.js.map"), map);
    const why = await explainSizeByPackage(exp, act);
    expect(why.rows.length).toBe(13);
    expect(why.rows.at(-1)!.name).toBe("(2 smaller differences)");
    const sum = why.rows.reduce((n, r) => n + r.deltaBytes, 0);
    expect(sum).toBe(why.actualScriptBytes! - why.expectedScriptBytes!);
    expect(why.expectedScriptBytes).toBe(Buffer.byteLength(lines(15, 4)));
  } finally {
    await rm(exp, { recursive: true, force: true });
    await rm(act, { recursive: true, force: true });
  }
});
