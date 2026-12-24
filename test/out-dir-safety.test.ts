import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, initProject } from "../src";
import { assertSafeOutDir } from "../src/build";

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-outdir-"));
  roots.push(dir);
  return dir;
}

test("a folder is replaced only when it is empty, missing or an earlier extension build", async () => {
  const base = await scratch();
  const root = join(base, "project");
  const src = join(root, "src");
  await mkdir(src, { recursive: true });
  const out = (name: string) => join(base, name);

  expect(() => assertSafeOutDir(out("missing"), root, src)).not.toThrow();

  await mkdir(out("empty"));
  expect(() => assertSafeOutDir(out("empty"), root, src)).not.toThrow();

  await mkdir(out("only-dotfiles"));
  await writeFile(join(out("only-dotfiles"), ".DS_Store"), "x");
  await writeFile(join(out("only-dotfiles"), ".gitkeep"), "");
  expect(() => assertSafeOutDir(out("only-dotfiles"), root, src)).not.toThrow();

  await mkdir(out("old-build"));
  await writeFile(join(out("old-build"), "manifest.json"), "{}");
  await writeFile(join(out("old-build"), "background.js"), "x");
  expect(() => assertSafeOutDir(out("old-build"), root, src)).not.toThrow();
});

test("a folder with someone else's files is refused, with a message that says what to do", async () => {
  const base = await scratch();
  const root = join(base, "project");
  const src = join(root, "src");
  await mkdir(src, { recursive: true });
  for (const name of ["documents", ".git", "node_modules"]) {
    const dir = join(base, name);
    await mkdir(dir);
    await writeFile(join(dir, "precious.txt"), "keep me");
    expect(() => assertSafeOutDir(dir, root, src)).toThrow(/does not look like an extension build/);
    expect(() => assertSafeOutDir(dir, root, src)).toThrow(/precious\.txt/);
  }
  await writeFile(join(base, "a-file"), "x");
  expect(() => assertSafeOutDir(join(base, "a-file"), root, src)).toThrow(/is a file/);
});

test("a config that points outDir at an unrelated folder does not wipe it when the project is built", async () => {
  const base = await scratch();
  const victim = join(base, "victim");
  await mkdir(victim);
  await writeFile(join(victim, "precious.txt"), "keep me");
  const dir = join(base, "app");
  await initProject(dir, "vanilla-ts");
  await rm(join(dir, "extkit.config.ts"), { force: true });
  await writeFile(join(dir, "extkit.config.jsonc"), JSON.stringify({ outDir: victim }));
  await expect(buildExtension(dir, { browser: "chrome" })).rejects.toThrow("does not look like an extension build");
  expect(existsSync(join(victim, "precious.txt"))).toBe(true);
});

test("building again over the project's own earlier output still works", async () => {
  const base = await scratch();
  const dir = join(base, "app");
  await initProject(dir, "vanilla-ts");
  const first = await buildExtension(dir, { browser: "chrome" });
  const second = await buildExtension(dir, { browser: "chrome" });
  expect(second.outDir).toBe(first.outDir);
  expect(existsSync(join(second.outDir, "manifest.json"))).toBe(true);
});
