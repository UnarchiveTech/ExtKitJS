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
