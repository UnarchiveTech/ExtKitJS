// The end of `extkit migrate --verify`: every check (prepare and build, parity with the old output, a real browser, the
// project's tests) in one list, and one verdict.
import type { LoopReport } from "../mcp/agent-loop";
import type { VerifyMigrationResult } from "./rehearsal";

export interface VerificationVerdict {
  passed: boolean;
  checks: Array<{ name: string; status: "pass" | "fail" | "skipped"; note?: string }>;
  /** What failed, one line each. */
  problems: string[];
}

const first = (text: string) => text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? text;

export function summarizeVerification(verification: VerifyMigrationResult, loop?: LoopReport): VerificationVerdict {
  const checks: VerificationVerdict["checks"] = [];
  const problems: string[] = [];

  const built = Boolean(verification.builtOutDir);
  checks.push({ name: "build", status: built ? "pass" : "fail", ...(built ? {} : { note: first(verification.errors[0] ?? "the build failed") }) });
  if (!built) problems.push(`The build failed: ${first(verification.errors[0] ?? "no reason given")}`);

  if (verification.parity) {
    const ok = verification.parity.runtimeCompatible;
    const bundlerOnly = ok && !verification.parity.compatible;
    checks.push({
      name: "parity with the old output",
      status: ok ? "pass" : "fail",
      ...(ok ? (bundlerOnly ? { note: verification.parity.background.note ?? "only bundler differences, such as the background as a module" } : {}) : { note: first(verification.parity.summary[0] ?? "differences found") }),
    });
    if (!ok) problems.push(`The build differs from the old output: ${verification.parity.summary.slice(0, 3).join("; ")}`);
  } else {
    checks.push({ name: "parity with the old output", status: "skipped", note: "no earlier build output to compare with" });
  }

  for (const step of loop?.steps ?? []) {
    // The build line above is the verification build; the loop's own build is listed only when it failed.
    if (step.name === "build" && step.status !== "fail") continue;
    const name = step.name === "smoke" ? "browser smoke test" : step.name === "test" ? "project tests" : step.name === "build" ? "build in the check loop" : step.name;
    checks.push({ name, status: step.status, ...(step.note ? { note: step.note } : {}) });
  }
  for (const issue of loop?.issues ?? []) {
    if (issue.level === "error") problems.push(`${issue.step}: ${issue.message}`);
  }
  // Parity errors are already listed above; a build error from the loop is the same as the build line.
  const failed = checks.some((c) => c.status === "fail");
  return { passed: !failed && problems.length === 0, checks, problems: [...new Set(problems)] };
}

export function formatVerification(verification: VerifyMigrationResult, loop: LoopReport | undefined, verdict: VerificationVerdict): string {
  const mark = { pass: "pass   ", fail: "FAIL   ", skipped: "skipped" } as const;
  const lines = ["Migration check", ...verdict.checks.map((c) => `  ${mark[c.status]} ${c.name}${c.note ? ` (${c.note})` : ""}`)];
  if (verdict.problems.length > 0) lines.push("", "What failed:", ...verdict.problems.map((p) => `  - ${p}`));
  if (loop && !loop.ok) lines.push("", `Next: ${loop.next}`);
  const skipped = verdict.checks.filter((c) => c.status === "skipped").map((c) => c.name);
  lines.push("", verdict.passed ? `MIGRATION VERIFIED${skipped.length ? ` (not checked: ${skipped.join(", ")})` : ""}` : "MIGRATION NOT VERIFIED");
  void verification;
  return lines.join("\n");
}
