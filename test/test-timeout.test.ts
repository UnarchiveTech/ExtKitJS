import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnBunTest } from "../src/mcp/agent-loop";
import { summarizeVerification } from "../src/quality/migrate-verdict";

test.skipIf(process.platform === "win32")("a test run that never ends is stopped with its child processes, and the wait returns", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-timeout-"));
  try {
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ name: "t", scripts: { test: "sh -c 'sleep 60 & wait'" } }),
    );
    const started = Date.now();
    const res = await spawnBunTest(dir, 800);
    expect(res.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(8000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);

test("a build failure in the loop is a failed check and a problem, not a verified migration", () => {
  const verification = { builtOutDir: "/x", errors: [] } as never;
  const loop = {
    ok: false,
    next: "fix the build",
    steps: [{ name: "build", status: "fail", durationMs: 1, note: "1 error" }],
    issues: [{ step: "build", level: "error", code: "X", message: "bad import" }],
  } as never;
  const verdict = summarizeVerification(verification, loop);
  expect(verdict.passed).toBe(false);
  expect(verdict.checks.some((c) => c.name === "build in the check loop" && c.status === "fail")).toBe(true);
  expect(verdict.problems.join(" ")).toContain("bad import");
});
