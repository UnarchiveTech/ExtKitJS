import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { runDoctor } from "../src/quality/doctor";
import { applyOutputDirChoice, shouldAskOutputDir, sourceOutputDir } from "../src/migrate/migrate-output-dir";
import { DEFAULT_OUT_ROOT, outDirRoot } from "../src/build/out-dir";
import { noteLegacyOutDir } from "../src/build";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(files: Record<string, string> = {}, config = ""): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-outdir-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`);
  await Bun.write(join(dir, "entrypoints", "background.ts"), "export default () => {};\n");
  for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
  return dir;
}

test("builds go to dist/<browser>-mv<n> by default", async () => {
  expect(DEFAULT_OUT_ROOT).toBe("dist");
  const dir = await project();
  expect((await loadConfig(dir, { browser: "firefox", manifestVersion: 2 })).outDir).toBe(join(dir, "dist", "firefox-mv2"));
});

test("outDirTemplate names a folder inside dist, and a leading dist/ or dist/ is not nested again", async () => {
  for (const template of ["{{browser}}-x", "dist/{{browser}}-x", "dist/{{browser}}-x", "./dist/{{browser}}-x"]) {
    const dir = await project({}, `outDirTemplate: ${JSON.stringify(template)}`);
    expect((await loadConfig(dir, { browser: "chrome" })).outDir, template).toBe(join(dir, "dist", "chrome-x"));
  }
});

test("outDir takes the same placeholders, so any folder works with several browsers", async () => {
  const dir = await project({}, `outDir: ".output/{{browser}}-mv{{manifestVersion}}"`);
  expect((await loadConfig(dir, { browser: "chrome" })).outDir).toBe(join(dir, ".output", "chrome-mv3"));
  expect((await loadConfig(dir, { browser: "firefox" })).outDir).toBe(join(dir, ".output", "firefox-mv3"));
  const plain = await project({}, `outDir: "build"`);
  expect((await loadConfig(plain, { browser: "chrome" })).outDir).toBe(join(plain, "build"));
});

test("outDirRoot is the top folder inside the project, and nothing for a folder outside it", () => {
  expect(outDirRoot("/p", "/p/dist/chrome-mv3")).toBe("dist");
  expect(outDirRoot("/p", "/p/build")).toBe("build");
  expect(outDirRoot("/p", "/elsewhere/out")).toBeUndefined();
  expect(outDirRoot("/p", "/p")).toBeUndefined();
});

test("doctor checks that the configured output folder is ignored by git", async () => {
  const ok = await project({ ".gitignore": "node_modules/\ndist/\n.extkit/\n" });
  expect((await runDoctor(ok)).checks.find((c) => c.name === "gitignore")?.message).toContain("dist");
  const missing = await project({ ".gitignore": "node_modules/\n.extkit/\n" });
  const warn = (await runDoctor(missing)).checks.find((c) => c.name === "gitignore");
  expect(warn?.status).toBe("warn");
  expect(warn?.message).toContain("dist/");
  // A project that builds into its own folder is asked to ignore that one instead.
  const custom = await project({ ".gitignore": "node_modules/\n.extkit/\n" }, `outDir: "out/{{browser}}"`);
  expect((await runDoctor(custom)).checks.find((c) => c.name === "gitignore")?.message).toContain("out/");
});

test("migration: each tool's old output folder is known", () => {
  expect(sourceOutputDir("wxt")).toBe(".output");
  expect(sourceOutputDir("plasmo")).toBe("build");
  expect(sourceOutputDir("crxjs")).toBe("dist");
});

test("migration, keep: outDir is written so builds go on landing in the old folder, once", async () => {
  const dir = await project({}, "");
  const first = await applyOutputDirChoice(dir, "wxt", "keep", false);
  expect(first.changedFiles).toHaveLength(1);
  const text = await Bun.file(join(dir, "extkit.config.ts")).text();
  expect(text).toContain('outDir: ".output/{{browser}}-mv{{manifestVersion}}"');
  expect((await loadConfig(dir, { browser: "chrome" })).outDir).toBe(join(dir, ".output", "chrome-mv3"));
  // Asking again changes nothing: the config already names an output folder.
  expect((await applyOutputDirChoice(dir, "wxt", "keep", false)).changedFiles).toHaveLength(0);
  // A dry run writes nothing.
  const dry = await project({}, "");
  const before = await Bun.file(join(dry, "extkit.config.ts")).text();
  await applyOutputDirChoice(dry, "plasmo", "keep", true);
  expect(await Bun.file(join(dry, "extkit.config.ts")).text()).toBe(before);
});

test("migration, switch: scripts and .gitignore move to dist, and CI files that still name the old folder are listed", async () => {
  const dir = await project({
    ".gitignore": "node_modules/\n",
    "package.json": JSON.stringify({ name: "p", scripts: { check: "ls build/chrome-mv3-prod", ship: "web-ext build -s build/firefox-mv3-dev", tsc: "tsc --outDir dist" } }),
    ".github/workflows/ci.yml": "jobs:\n  a:\n    steps:\n      - run: zip -r x.zip build/chrome-mv3-prod\n",
  });
  const res = await applyOutputDirChoice(dir, "plasmo", "switch", false);
  const scripts = JSON.parse(await Bun.file(join(dir, "package.json")).text()).scripts;
  expect(scripts.check).toBe("ls dist/chrome-mv3");
  expect(scripts.ship).toBe("web-ext build -s dist/firefox-mv3");
  expect(scripts.tsc).toBe("tsc --outDir dist"); // not a browser build folder: left alone
  expect(await Bun.file(join(dir, ".gitignore")).text()).toContain("dist/");
  expect(res.warnings.join("\n")).toContain(".github/workflows/ci.yml:4");
  // Nothing is written in a dry run.
  const dry = await project({ "package.json": JSON.stringify({ name: "p", scripts: { check: "ls build/chrome-mv3-prod" } }) });
  await applyOutputDirChoice(dry, "plasmo", "switch", true);
  expect(JSON.parse(await Bun.file(join(dry, "package.json")).text()).scripts.check).toBe("ls build/chrome-mv3-prod");
});

test("extkit migrate --keep-output-dir keeps a WXT project's .output scripts and writes outDir", async () => {
  const dir = await project({
    "wxt.config.ts": "export default { };\n",
    "package.json": JSON.stringify({ name: "p", scripts: { check: "ls .output/chrome-mv3" } }),
  });
  await mkdir(join(dir, ".output"), { recursive: true });
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const keep = Bun.spawnSync([process.execPath, "run", cli, "migrate", dir, "--from", "wxt", "--write", "--keep-output-dir"], { stdout: "pipe", stderr: "pipe" });
  expect(keep.exitCode).toBe(0);
  expect(JSON.parse(await Bun.file(join(dir, "package.json")).text()).scripts.check).toBe("ls .output/chrome-mv3");
  expect(await Bun.file(join(dir, "extkit.config.ts")).text()).toContain('outDir: ".output/');
  expect(existsSync(join(dir, ".output"))).toBe(true);
});

test("extkit migrate without a terminal switches a WXT project to dist", async () => {
  const dir = await project({
    "wxt.config.ts": "export default { };\n",
    "package.json": JSON.stringify({ name: "p", scripts: { check: "ls .output/chrome-mv3" } }),
  });
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const run = Bun.spawnSync([process.execPath, "run", cli, "migrate", dir, "--from", "wxt", "--write"], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  expect(run.exitCode).toBe(0);
  expect(JSON.parse(await Bun.file(join(dir, "package.json")).text()).scripts.check).toBe("ls dist/chrome-mv3");
});

test("migration asks only when the old output folder is a visible one the project may want to keep", () => {
  expect(shouldAskOutputDir("wxt")).toBe(false); // .output is hidden in Finder and in "Load unpacked": move to dist
  expect(shouldAskOutputDir("plasmo")).toBe(true); // build is visible: the project's choice
  expect(shouldAskOutputDir("dist-framework")).toBe(false); // already ExtKit's own folder
});

test("a project with an old .extension folder is told once that it is no longer used", async () => {
  const dir = await project();
  await mkdir(join(dir, ".extension", "chrome-mv3"), { recursive: true });
  const seen: string[] = [];
  const original = console.warn;
  console.warn = (...a: unknown[]) => void seen.push(a.join(" "));
  try {
    noteLegacyOutDir(dir, join(dir, "dist", "chrome-mv3"));
    noteLegacyOutDir(dir, join(dir, "dist", "chrome-mv3"));
    // A project with its own outDir, or with no old folder, is not told anything.
    noteLegacyOutDir(await project(), join(dir, "dist", "chrome-mv3"));
    noteLegacyOutDir(dir, join(dir, "out", "chrome-mv3"));
  } finally {
    console.warn = original;
  }
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain(".extension");
});
