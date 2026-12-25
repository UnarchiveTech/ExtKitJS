import { expect, test } from "bun:test";
import { formatVerification, summarizeVerification } from "../src/quality/migrate-verdict";
import type { LoopReport } from "../src/mcp/agent-loop";
import type { VerifyMigrationResult } from "../src/quality/rehearsal";

const built: VerifyMigrationResult = { passed: true, score: 100, builtOutDir: "/x/dist/chrome-mv3", errors: [] };
const loop = (over: Partial<LoopReport> = {}): LoopReport => ({
  ok: true,
  browser: "chrome",
  steps: [
    { name: "build", status: "pass", durationMs: 1 },
    { name: "smoke", status: "pass", durationMs: 1 },
    { name: "test", status: "pass", durationMs: 1 },
  ],
  issues: [],
  next: "Nothing left.",
  ...over,
});

test("everything passing ends in one verified verdict", () => {
  const v = summarizeVerification(built, loop());
  expect(v.passed).toBe(true);
  expect(formatVerification(built, loop(), v)).toContain("MIGRATION VERIFIED");
});

test("a failing project test fails the verdict and says what failed", () => {
  const l = loop({
    ok: false,
    steps: [
      { name: "build", status: "pass", durationMs: 1 },
      { name: "smoke", status: "skipped", durationMs: 0, note: "no chrome browser found" },
      { name: "test", status: "fail", durationMs: 1 },
    ],
    issues: [{ step: "test", level: "error", code: "TEST_FAILED", message: "bun test exited with 1" }],
    next: "Fix the tests.",
  });
  const v = summarizeVerification(built, l);
  expect(v.passed).toBe(false);
  const text = formatVerification(built, l, v);
  expect(text).toContain("MIGRATION NOT VERIFIED");
  expect(text).toContain("test: bun test exited with 1");
});

test("a build that failed is the verdict even without a loop", () => {
  const failed: VerifyMigrationResult = { passed: false, score: 0, errors: ["undefined is not an object (evaluating 'pkg.version')"] };
  const v = summarizeVerification(failed, undefined);
  expect(v.passed).toBe(false);
  expect(v.problems[0]).toContain("pkg.version");
});

test("steps that were skipped are named in a passing verdict", () => {
  const l = loop({ steps: [{ name: "build", status: "pass", durationMs: 1 }, { name: "smoke", status: "skipped", durationMs: 0 }, { name: "test", status: "pass", durationMs: 1 }] });
  const v = summarizeVerification(built, l);
  expect(formatVerification(built, l, v)).toContain("not checked: parity with the old output, browser smoke test");
});

test("the project's own test script is what runs, not plain bun test", async () => {
  const { testCommand } = await import("../src/mcp/agent-loop");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "extkit-testcmd-"));
  try {
    expect((await testCommand(dir)).slice(1)).toEqual(["test"]);
    await Bun.write(join(dir, "package.json"), JSON.stringify({ scripts: { test: "bun test --isolate" } }));
    expect((await testCommand(dir)).slice(1)).toEqual(["run", "test"]);
    await Bun.write(join(dir, "package.json"), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
    expect((await testCommand(dir)).slice(1)).toEqual(["test"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a bundler-only parity difference (background as a module) does not fail the verdict", () => {
  const parity = {
    compatible: false,
    runtimeCompatible: true,
    background: { match: false, note: "Expected ESM bundler difference" },
    summary: ["Parity: RUNTIME COMPATIBLE (expected bundler diffs)"],
  } as unknown as NonNullable<VerifyMigrationResult["parity"]>;
  const v = summarizeVerification({ ...built, parity }, loop());
  expect(v.passed).toBe(true);
  expect(v.checks.find((c) => c.name === "parity with the old output")).toMatchObject({ status: "pass", note: "Expected ESM bundler difference" });
});

test("the project's tests run with NODE_ENV=test even when this process was left at production", async () => {
  const { spawnBunTest } = await import("../src/mcp/agent-loop");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "extkit-testenv-"));
  const previous = process.env.NODE_ENV;
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "t" }));
    await Bun.write(join(dir, "env.test.ts"), `import { test, expect } from "bun:test";\ntest("env", () => { expect(process.env.NODE_ENV).toBe("test"); });\n`);
    process.env.NODE_ENV = "production";
    const res = await spawnBunTest(dir, 30_000);
    expect(res.code).toBe(0);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
