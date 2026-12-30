import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";
import { backupDirFor, buildInfoPath, describeChange, diffBuilds, type BuildInfo } from "../src/build/build-info";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(config = ""): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-record-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`,
  );
  await Bun.write(join(dir, "entrypoints", "background.ts"), "console.log('one');\n");
  return dir;
}

test("diffBuilds lists added, removed and changed files and the size difference", () => {
  const c = diffBuilds({ "a.js": 10, "b.js": 5, "c.js": 1 }, { "a.js": 12, "c.js": 1, "d.js": 3 });
  expect(c).toEqual({ added: ["d.js"], removed: ["b.js"], changed: ["a.js"], bytesDelta: 0 });
  expect(describeChange(c)).toContain("1 added, 1 removed, 1 changed");
  expect(describeChange({ added: [], removed: [], changed: [], bytesDelta: 0 })).toContain("no changes");
});

test("a build writes a record next to the build folder, not inside it, and the next one says what changed", async () => {
  const dir = await project();
  const first = await buildExtension(dir, { browser: "chrome" });
  const infoFile = buildInfoPath(first.outDir);
  expect(infoFile).toBe(join(dir, "dist", "chrome-mv3.build-info.json"));
  expect(existsSync(join(first.outDir, "build-info.json"))).toBe(false);
  const info1 = (await Bun.file(infoFile).json()) as BuildInfo;
  expect(info1.browser).toBe("chrome");
  expect(info1.version).toBe("1.0.0");
  expect(info1.files["manifest.json"]).toBeGreaterThan(0);
  expect(info1.sincePrevious).toBeUndefined();
  expect(first.sincePrevious).toBeUndefined();

  await Bun.write(join(dir, "entrypoints", "background.ts"), "console.log('two, and a longer message than before');\n");
  await Bun.write(join(dir, "entrypoints", "popup", "index.html"), "<!doctype html><title>x</title><p>hi</p>\n");
  const second = await buildExtension(dir, { browser: "chrome" });
  expect(second.sincePrevious?.changed).toContain("background.js");
  expect(second.sincePrevious?.added.some((f) => f.includes("popup"))).toBe(true);
  const info2 = (await Bun.file(infoFile).json()) as BuildInfo;
  expect(info2.sincePrevious?.builtAt).toBe(info1.builtAt);
  // No backup unless asked for.
  expect(existsSync(backupDirFor(first.outDir))).toBe(false);
});

test("keepPreviousBuild keeps exactly one earlier build as <outDir>-backup", async () => {
  const dir = await project("keepPreviousBuild: true");
  const first = await buildExtension(dir, { browser: "chrome" });
  const backup = backupDirFor(first.outDir);
  expect(existsSync(backup)).toBe(false); // nothing earlier to keep
  await Bun.write(join(dir, "entrypoints", "background.ts"), "console.log('two');\n");
  await buildExtension(dir, { browser: "chrome" });
  expect(await Bun.file(join(backup, "background.js")).text()).toContain("one");
  await Bun.write(join(dir, "entrypoints", "background.ts"), "console.log('three');\n");
  await buildExtension(dir, { browser: "chrome" });
  expect(await Bun.file(join(backup, "background.js")).text()).toContain("two");
  expect((await readdir(join(dir, "dist"))).filter((n) => n.includes("__extkit"))).toEqual([]);
});
