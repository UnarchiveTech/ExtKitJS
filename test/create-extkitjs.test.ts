import { afterAll, beforeAll, expect, onTestFinished, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PKG = join(import.meta.dir, "..", "packages", "create-extkitjs");
// Outside the repo: inside it, Bun resolves "extkitjs" to this very package instead of the stand-in.
const TMP = mkdtempSync(join(realpathSync(tmpdir()), "create-extkitjs-"));

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  // A stand-in extkitjs whose launcher prints what it was asked to do, so the test needs no Bun child or build output.
  const fake = join(TMP, "node_modules", "extkitjs");
  await mkdir(join(fake, "bin"), { recursive: true });
  await Bun.write(join(fake, "package.json"), JSON.stringify({ name: "extkitjs", version: "1.0.0" }));
  await Bun.write(join(fake, "bin", "extkit.mjs"), `console.log(JSON.stringify(process.argv.slice(2))); process.exit(Number(process.env.FAKE_EXIT ?? 0));\n`);
  await mkdir(join(TMP, "node_modules", "create-extkitjs"), { recursive: true });
  await Bun.write(join(TMP, "node_modules", "create-extkitjs", "index.mjs"), await Bun.file(join(PKG, "index.mjs")).text());
});
afterAll(() => rm(TMP, { recursive: true, force: true }));

const script = () => join(TMP, "node_modules", "create-extkitjs", "index.mjs");

async function run(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn([process.execPath, script(), ...args], { cwd: TMP, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out: out.trim(), err };
}

test("create-extkitjs runs extkit init with the same arguments", async () => {
  expect(JSON.parse((await run(["my-ext", "--template", "react-ts"])).out)).toEqual(["init", "my-ext", "--template", "react-ts"]);
  expect(JSON.parse((await run([])).out)).toEqual(["init"]);
});

test("its exit code is extkit's exit code", async () => {
  expect((await run(["x"], { FAKE_EXIT: "3" })).code).toBe(3);
  expect((await run(["x"])).code).toBe(0);
});

test("without the extkitjs package it says what to do instead of throwing", async () => {
  // Its own temp dir: under TMP the stand-in extkitjs would be found by walking up.
  const lone = mkdtempSync(join(realpathSync(tmpdir()), "create-extkitjs-lone-"));
  onTestFinished(() => rm(lone, { recursive: true, force: true }));
  await Bun.write(join(lone, "index.mjs"), await Bun.file(join(PKG, "index.mjs")).text());
  const proc = Bun.spawn([process.execPath, "--no-install", join(lone, "index.mjs")], { cwd: lone, stdout: "pipe", stderr: "pipe" });
  const err = await new Response(proc.stderr).text();
  expect(await proc.exited).toBe(1);
  expect(err).toContain("bunx extkitjs@canary init");
});

test("the package is publishable: a bin, a dependency on extkitjs, and only its own files", async () => {
  const pkg = JSON.parse(await Bun.file(join(PKG, "package.json")).text());
  expect(pkg.name).toBe("create-extkitjs");
  expect(pkg.bin["create-extkitjs"]).toBe("./index.mjs");
  expect(pkg.dependencies.extkitjs).toBeTruthy();
  expect((await Bun.file(join(PKG, pkg.bin["create-extkitjs"])).text()).startsWith("#!/usr/bin/env node")).toBe(true);
  for (const f of pkg.files) expect(await Bun.file(join(PKG, f)).exists(), f).toBe(true);
});

test("against the real launcher, it creates a project", async () => {
  const root = join(import.meta.dir, "..");
  if (!(await Bun.file(join(root, "dist", "cli.js")).exists())) return; // needs `bun run build:cli`
  const dir = join(TMP, "real");
  await mkdir(join(dir, "node_modules"), { recursive: true });
  await symlink(root, join(dir, "node_modules", "extkitjs"));
  await Bun.write(join(dir, "index.mjs"), await Bun.file(join(PKG, "index.mjs")).text());
  const proc = Bun.spawn([process.execPath, join(dir, "index.mjs"), "made", "--template", "vanilla-ts"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await Bun.file(join(dir, "made", "extkit.config.ts")).exists()).toBe(true);
});
