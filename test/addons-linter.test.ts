// `extkit audit --addon-lint`: addons-linter's answer becomes audit findings.
import { expect, test } from "bun:test";
import { parseAddonsLinterOutput, withAddonsLinter } from "../src/quality/addons-linter";
import type { AuditReport } from "../src/quality";

const output = JSON.stringify({
  errors: [{ code: "MANIFEST_FIELD_REQUIRED", message: "/version is required", description: "The version \n  field is required.", file: "manifest.json" }],
  warnings: [{ code: "UNSAFE_VAR_ASSIGNMENT", message: "Unsafe assignment to innerHTML", description: "x".repeat(400), file: "popup.js", line: 12 }],
  notices: [{ code: "MISSING_ICON", message: "No icon" }],
});

const baseReport = (): AuditReport => ({
  ok: true, detectedApis: [], declaredPermissions: [], suggestedPermissions: [], unusedDeclaredPermissions: [],
  escalatedPermissions: [], escalatedHostPermissions: [], findings: [{ level: "info", code: "OWN", message: "own finding" }],
});

test("errors, warnings and notices become error, warn and info findings with a prefixed code", () => {
  const f = parseAddonsLinterOutput(output);
  expect(f.map((x) => [x.level, x.code])).toEqual([
    ["error", "AMO_LINT_MANIFEST_FIELD_REQUIRED"],
    ["warn", "AMO_LINT_UNSAFE_VAR_ASSIGNMENT"],
    ["info", "AMO_LINT_MISSING_ICON"],
  ]);
  expect(f[0]).toMatchObject({ file: "manifest.json", fix: "The version field is required." });
  expect(f[1]!.message).toBe("Unsafe assignment to innerHTML (line 12)");
  expect(f[1]!.fix!.length).toBe(240);
  expect(f[2]!.fix).toBeUndefined();
});

test("output that is not JSON is an error that says so, and an empty answer has no findings", () => {
  expect(() => parseAddonsLinterOutput("Error: boom")).toThrow("did not print JSON");
  expect(parseAddonsLinterOutput("{}")).toEqual([]);
});

test("the report keeps its own findings, and stops being ok when the linter found an error", async () => {
  const dirs: string[] = [];
  const failed = await withAddonsLinter(baseReport(), "/build", { run: async (d) => (dirs.push(d), output) });
  expect(dirs).toEqual(["/build"]);
  expect(failed.ok).toBe(false);
  expect(failed.findings[0]!.code).toBe("OWN");
  expect(failed.findings).toHaveLength(4);
});

test("warnings fail the report only in strict mode", async () => {
  const warnOnly = JSON.stringify({ warnings: [{ code: "W", message: "w" }] });
  expect((await withAddonsLinter(baseReport(), "/b", { run: async () => warnOnly })).ok).toBe(true);
  expect((await withAddonsLinter(baseReport(), "/b", { run: async () => warnOnly, strict: true })).ok).toBe(false);
});
