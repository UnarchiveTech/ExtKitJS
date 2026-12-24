import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { discoverPlasmoEntrypoints } from "../src/compat/plasmo";
import { readDirSorted, scanSorted } from "../src/util/sorted-fs";

const TMP = join(import.meta.dir, ".tmp-sorted-fs");

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(join(TMP, "tabs"), { recursive: true });
  // Created out of order on purpose.
  for (const name of ["zeta.txt", "alpha.txt", "Mid.txt", "beta.txt"]) await Bun.write(join(TMP, name), "x");
  await Bun.write(join(TMP, "tabs", "page.html"), "<!doctype html><body></body>");
  await Bun.write(join(TMP, "tabs", "page.tsx"), "export default function Page() { return null }\n");
  await Bun.write(join(TMP, "tabs", "only.html"), "<!doctype html><body></body>");
  await Bun.write(join(TMP, "package.json"), JSON.stringify({ name: "p", dependencies: { plasmo: "1.0.0" } }));
});

afterAll(() => rm(TMP, { recursive: true, force: true }));

test("readDirSorted and scanSorted return names in a fixed order", async () => {
  expect(readDirSorted(TMP).filter((e) => e.name.endsWith(".txt")).map((e) => e.name)).toEqual(["Mid.txt", "alpha.txt", "beta.txt", "zeta.txt"]);
  expect(await scanSorted(new Bun.Glob("*.txt"), { cwd: TMP, onlyFiles: true })).toEqual(["Mid.txt", "alpha.txt", "beta.txt", "zeta.txt"]);
});

test("a Plasmo tab with both a .tsx and a .html of the same name is the .tsx page, whatever order the file system lists them in", async () => {
  const found = await discoverPlasmoEntrypoints(TMP, { writeAutoBg: false });
  const tabs = found.filter((e) => e.kind === "unlisted").sort((a, b) => a.name.localeCompare(b.name));
  expect(tabs.map((e) => [e.name, e.inputPath.slice(TMP.length + 1).replaceAll("\\", "/")])).toEqual([
    ["only", "tabs/only.html"],
    ["page", "tabs/page.tsx"],
  ]);
});
