// Replacing the extension's own files for a route (Firefox): what is written, what is put back, and in which order when routes overlap.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOverrides, listFiles } from "../src/testing/file-overrides";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const make = async () => {
  const d = await mkdtemp(join(tmpdir(), "extkit-overrides-"));
  dirs.push(d);
  await Bun.write(join(d, "chunks", "a.js"), "original a");
  await Bun.write(join(d, "b.js"), "original b");
  return d;
};
const text = (d: string, rel: string) => Bun.file(join(d, rel)).text();
const enc = (s: string) => new TextEncoder().encode(s);

test("the files of a folder are listed with forward slashes", async () => {
  const d = await make();
  expect(listFiles(d).sort()).toEqual(["b.js", "chunks/a.js"]);
  expect(listFiles(join(d, "nope"))).toEqual([]);
});

test("a file is replaced, removed, and put back", async () => {
  const d = await make();
  const o = new FileOverrides(d);
  const undoA = await o.apply("chunks/a.js", enc("mocked"));
  const undoB = await o.apply("b.js", null);
  expect(await text(d, "chunks/a.js")).toBe("mocked");
  expect(existsSync(join(d, "b.js"))).toBe(false);
  await undoB();
  expect(await text(d, "b.js")).toBe("original b");
  await undoA();
  expect(await text(d, "chunks/a.js")).toBe("original a");
  expect(o.active).toBe(false);
});

test("routes that overlap on a file stack: the newest wins, and the one below is back when it goes", async () => {
  const d = await make();
  const o = new FileOverrides(d);
  const first = await o.apply("b.js", enc("one"));
  const second = await o.apply("b.js", enc("two"));
  expect(await text(d, "b.js")).toBe("two");
  await second();
  expect(await text(d, "b.js")).toBe("one");
  await first();
  expect(await text(d, "b.js")).toBe("original b");
});

test("restoring everything puts back replaced files and files that were removed", async () => {
  const d = await make();
  const o = new FileOverrides(d);
  await o.apply("chunks/a.js", null);
  await o.apply("b.js", enc("x"));
  await o.restoreAll();
  expect(await text(d, "chunks/a.js")).toBe("original a");
  expect(await text(d, "b.js")).toBe("original b");
});

test("a run that exits puts the files back", async () => {
  const d = await make();
  const script = `import { FileOverrides } from ${JSON.stringify(new URL("../src/testing/file-overrides.ts", import.meta.url).pathname)};
const o = new FileOverrides(${JSON.stringify(d)});
await o.apply("b.js", new TextEncoder().encode("changed"));
await o.apply("chunks/a.js", null);`;
  const run = Bun.spawn([process.execPath, "-e", script]);
  await run.exited;
  expect(await text(d, "b.js")).toBe("original b");
  expect(await text(d, "chunks/a.js")).toBe("original a");
});
