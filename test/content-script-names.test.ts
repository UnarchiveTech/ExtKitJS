import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { discoverEntrypoints } from "../src/build/entrypoints";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const CONTENT = `export default { matches: ["https://example.com/*"], main() {} };\n`;

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-cs-names-"));
  dirs.push(dir);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(dir, "entrypoints", rel, ".."), { recursive: true });
    await Bun.write(join(dir, "entrypoints", rel), text);
  }
  return dir;
}

async function contentNames(dir: string): Promise<string[]> {
  const found = await discoverEntrypoints(join(dir, "entrypoints"));
  return found.filter((e) => e.kind === "content").map((e) => e.name);
}

test("index.content.ts straight in entrypoints/ is named after the file, not after the folder '.'", async () => {
  const dir = await project({ "index.content.ts": CONTENT });
  expect(await contentNames(dir)).toEqual(["index"]);
});

test("index files inside a folder are still named after the folder", async () => {
  expect(await contentNames(await project({ "overlay/index.content.ts": CONTENT }))).toEqual(["overlay"]);
  expect(await contentNames(await project({ "content/index.ts": CONTENT }))).toEqual(["content"]);
});

test("the build lists a real file name for index.content.ts in the manifest and writes that file", async () => {
  const dir = await project({ "index.content.ts": CONTENT });
  const res = await buildExtension(dir, { browser: "chrome", manifestVersion: 3 });
  const manifest = await Bun.file(join(res.outDir, "manifest.json")).json();
  const js: string[] = manifest.content_scripts[0].js;
  expect(js).toEqual(["content-scripts/index.js"]);
  expect(existsSync(join(res.outDir, js[0]!))).toBe(true);
});
