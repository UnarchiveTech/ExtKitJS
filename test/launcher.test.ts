import { expect, test } from "bun:test";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error plain .mjs launcher helper without type declarations
import { NO_BUN_MESSAGE, resolveBun } from "../bin/resolve-bun.mjs";

// @ts-expect-error plain .mjs launcher helper without type declarations
import { runtimeWarning } from "../bin/runtime-note.mjs";

const LAUNCHER = join(import.meta.dir, "..", "bin", "extkit.mjs");

test("resolveBun prefers EXTKIT_BUN and does not fall through when it is wrong", () => {
  expect(resolveBun({ env: { EXTKIT_BUN: "/x/bun" }, exists: (p: string) => p === "/x/bun" })).toBe("/x/bun");
  expect(resolveBun({ env: { EXTKIT_BUN: "/missing", PATH: "/usr/bin" }, exists: () => false })).toBeUndefined();
});

test("resolveBun searches PATH, then the default install dir", () => {
  // Built with path.join/delimiter so the expectations hold on Windows too.
  const bunBin = (dir: string) => join(dir, "bun");
  const onPath = resolveBun({
    env: { PATH: ["/a", "/b"].join(delimiter) },
    platform: "linux",
    exists: (p: string) => p === bunBin("/b"),
  });
  expect(onPath).toBe(bunBin("/b"));

  const home = join("/home", "u");
  const fallbackPath = join(home, ".bun", "bin", "bun");
  const fallback = resolveBun({
    env: { PATH: "/a" },
    platform: "linux",
    home,
    exists: (p: string) => p === fallbackPath,
  });
  expect(fallback).toBe(fallbackPath);

  const customPath = join("/opt/bun", "bin", "bun");
  const custom = resolveBun({
    env: { PATH: "", BUN_INSTALL: "/opt/bun" },
    platform: "linux",
    exists: (p: string) => p === customPath,
  });
  expect(custom).toBe(customPath);
});

test("resolveBun looks for bun.exe on Windows", () => {
  const seen: string[] = [];
  resolveBun({
    env: { PATH: "C:\\bin" },
    platform: "win32",
    home: "C:\\Users\\u",
    exists: (p: string) => (seen.push(p), false),
  });
  expect(seen.every((p) => p.endsWith("bun.exe"))).toBe(true);
  expect(seen.length).toBeGreaterThan(0);
});

test("resolveBun returns undefined when Bun is nowhere", () => {
  expect(resolveBun({ env: { PATH: "/a" }, platform: "linux", home: "/h", exists: () => false })).toBeUndefined();
});

test("the missing-Bun message tells the user how to install it", () => {
  expect(NO_BUN_MESSAGE).toContain("bun.sh");
  expect(NO_BUN_MESSAGE).toContain("EXTKIT_BUN");
});

test("launcher exits 127 with install help when Bun cannot be found", async () => {
  const proc = Bun.spawn([process.execPath, LAUNCHER, "--version"], {
    env: { PATH: "", HOME: "/nonexistent", EXTKIT_BUN: "/nonexistent/bun", EXTKIT_LAUNCHER_FORCE_SPAWN: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  expect(code).toBe(127);
  expect(err).toContain("needs the Bun runtime");
});

test("launcher hands over to Bun, forwards args and propagates exit codes", async () => {
  const env = { ...process.env, EXTKIT_BUN: process.execPath, EXTKIT_LAUNCHER_FORCE_SPAWN: "1" } as Record<string, string>;
  const ok = Bun.spawn([process.execPath, LAUNCHER, "--version"], { env, stdout: "pipe", stderr: "pipe" });
  const [okCode, okOut] = await Promise.all([ok.exited, new Response(ok.stdout).text()]);
  expect(okCode).toBe(0);
  expect(okOut).toMatch(/^extkit v\d/);

  const bad = Bun.spawn([process.execPath, LAUNCHER, "definitely-not-a-command"], { env, stdout: "pipe", stderr: "pipe" });
  expect(await bad.exited).not.toBe(0);
});

test("Deno gets a warning that it is not officially supported; Node, Bun and a silenced run get none", () => {
  const warning = runtimeWarning({ globals: { Deno: {} }, env: {} });
  expect(warning).toContain("not officially supported");
  expect(warning).toContain("Bun");
  expect(warning).toContain("EXTKIT_NO_RUNTIME_WARNING=1");
  expect(runtimeWarning({ globals: {}, env: {} })).toBeUndefined(); // Node
  expect(runtimeWarning({ globals: { Bun: {}, Deno: {} }, env: {} })).toBeUndefined(); // Bun wins
  expect(runtimeWarning({ globals: { Deno: {} }, env: { EXTKIT_NO_RUNTIME_WARNING: "1" } })).toBeUndefined();
});

// Run by Node with a Deno global added, which is what the launcher sees under Deno's Node compatibility. Skipped where Node is not installed.
test.skipIf(!Bun.which("node"))("the launcher prints the Deno warning once, before it looks for Bun, when a Deno global exists", () => {
  const run = Bun.spawnSync([Bun.which("node")!, "-e", "globalThis.Deno = {}; import(process.env.L)"], {
    env: { PATH: "/nonexistent", EXTKIT_BUN: "/missing/bun", L: pathToFileURL(LAUNCHER).href },
  });
  const err = run.stderr.toString();
  expect(err.match(/not officially supported/g)?.length).toBe(1);
  expect(err.indexOf("not officially supported")).toBeLessThan(err.indexOf("Install Bun"));
  expect(run.exitCode).toBe(127);
  // The same run without a Deno global has no warning, only the missing-Bun message.
  const plain = Bun.spawnSync([Bun.which("node")!, "-e", "import(process.env.L)"], { env: { PATH: "/nonexistent", EXTKIT_BUN: "/missing/bun", L: pathToFileURL(LAUNCHER).href } });
  expect(plain.stderr.toString()).not.toContain("not officially supported");
  expect(plain.exitCode).toBe(127);
});
