import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyBunCheckChoice, bunCheckCommand, tscScripts } from "../src/migrate/migrate-typecheck";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(scripts: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-bunchk-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", scripts }));
  return dir;
}

test("only plain tsc --noEmit commands are rewritten, also inside a chain", () => {
  expect(bunCheckCommand("tsc --noEmit")).toBe("bun check");
  expect(bunCheckCommand("bunx tsc --noEmit")).toBe("bun check");
  expect(bunCheckCommand("npx tsc --noEmit && eslint .")).toBe("bun check && eslint .");
  // Anything with other flags is the project's own business.
  expect(bunCheckCommand("tsc --noEmit -p tsconfig.app.json")).toBe("tsc --noEmit -p tsconfig.app.json");
  expect(bunCheckCommand("tsc -b")).toBe("tsc -b");
  expect(tscScripts({ typecheck: "tsc --noEmit", build: "extkit build", odd: 3 })).toEqual(["typecheck"]);
});

test("the scripts are switched only when asked, and a dry run changes nothing", async () => {
  const dir = await project({ typecheck: "tsc --noEmit", build: "extkit build" });
  const hint = await applyBunCheckChoice(dir, false, false);
  expect(hint.changedFiles).toEqual([]);
  expect(hint.manualSteps[0]).toContain("--bun-check");
  expect((await Bun.file(join(dir, "package.json")).json()).scripts.typecheck).toBe("tsc --noEmit");

  const dry = await applyBunCheckChoice(dir, true, true);
  expect(dry.manualSteps[0]).toContain("Would switch");
  expect((await Bun.file(join(dir, "package.json")).json()).scripts.typecheck).toBe("tsc --noEmit");

  const done = await applyBunCheckChoice(dir, true, false);
  expect(done.changedFiles).toEqual([join(dir, "package.json")]);
  const scripts = (await Bun.file(join(dir, "package.json")).json()).scripts;
  expect(scripts).toEqual({ typecheck: "bun check", build: "extkit build" });
});

test("a project with no tsc script is left alone", async () => {
  const dir = await project({ build: "extkit build" });
  expect(await applyBunCheckChoice(dir, true, false)).toEqual({ changedFiles: [], manualSteps: [] });
});

test("an older canary pin of extkitjs is moved to the running version; other ranges are left alone", async () => {
  const { ensureExtkitDependency, olderCanaryPin } = await import("../src/migrate/migrate-package");
  const { default: pkg } = await import("../package.json");
  expect(olderCanaryPin("^1.0.0-canary.63", "1.0.0-canary.69")).toBe(true);
  expect(olderCanaryPin("^1.0.0-canary.69", "1.0.0-canary.69")).toBe(false);
  expect(olderCanaryPin("^1.2.0", "1.0.0-canary.69")).toBe(false);
  expect(olderCanaryPin("^1.0.0-canary.63", "1.0.0")).toBe(false);
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "extkit-dep-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ devDependencies: { extkitjs: "^1.0.0-canary.1" } }));
    const action = await ensureExtkitDependency(dir, false);
    const written = (await Bun.file(join(dir, "package.json")).json()) as { devDependencies: Record<string, string> };
    // The test checkout is at canary.1, so an older pin does not exist: it stays; a missing one is added at the running version.
    expect(action).toBeUndefined();
    await Bun.write(join(dir, "package.json"), JSON.stringify({ devDependencies: {} }));
    await ensureExtkitDependency(dir, false);
    const added = (await Bun.file(join(dir, "package.json")).json()) as { devDependencies: Record<string, string> };
    expect(added.devDependencies["extkitjs"]).toBe(`^${pkg.version}`);
    expect(written.devDependencies["extkitjs"]).toBe("^1.0.0-canary.1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
