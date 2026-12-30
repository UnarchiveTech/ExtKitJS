import { expect, test } from "bun:test";
import {
  createAnsi,
  formatAuditReport,
  formatCheckReport,
  formatDeterminismReport,
  formatDoctorReport,
  formatParityReport,
  formatSizeCauses,
  formatSmokeReport,
  printReport,
  shouldUseJson,
} from "../src/cli/ui";

const plain = createAnsi(false);
const asReport = <T>(v: unknown) => v as T;

test("colour is only added when enabled, and JSON is used when asked or piped", () => {
  expect(plain.green("x")).toBe("x");
  expect(createAnsi(true).red("x")).toBe("\x1b[31mx\x1b[0m");
  expect(shouldUseJson(true, true)).toBe(true);
  expect(shouldUseJson(false, false)).toBe(true);
  expect(shouldUseJson(false, true)).toBe(false);
  const out: string[] = [];
  const original = console.log;
  console.log = (s: string) => void out.push(s);
  try {
    printReport({ a: 1 }, true, () => "never");
    printReport({ a: 1 }, false, (d) => `a=${d.a}`, { isTty: true });
  } finally {
    console.log = original;
  }
  expect(JSON.parse(out[0]!)).toEqual({ a: 1 });
  expect(out[1]).toContain("a=1");
});

test("the doctor report shows each check with its status icon and fix", () => {
  const text = formatDoctorReport(
    asReport({
      ok: false,
      bunVersion: "1.5.0",
      platform: "linux",
      checks: [
        { name: "bun", status: "pass", message: "fine" },
        { name: "tmp", status: "warn", message: "slow", fixed: true },
        { name: "git", status: "fail", message: "missing", fix: "install git" },
      ],
    }),
    plain,
  );
  expect(text).toContain("FAIL");
  expect(text).toContain("✔ bun: fine");
  expect(text).toContain("! tmp: slow");
  expect(text).toContain("fixed");
  expect(text).toContain("✖ git: missing");
  expect(text).toContain("fix: install git");
});

test("the audit report lists permissions, escalations, applied fixes and findings", () => {
  const base = { ok: true, declaredPermissions: [], detectedApis: [], escalatedPermissions: [], escalatedHostPermissions: [], findings: [] };
  const clean = formatAuditReport(asReport(base), plain);
  expect(clean).toContain("PASS");
  expect(clean).toContain("(none)");
  expect(clean).toContain("No audit findings.");
  const busy = formatAuditReport(
    asReport({
      ...base,
      ok: false,
      declaredPermissions: ["tabs"],
      detectedApis: ["chrome.tabs"],
      escalatedPermissions: ["cookies"],
      escalatedHostPermissions: ["<all_urls>"],
      appliedFixes: ["added tabs"],
      findings: [
        { level: "error", code: "E1", message: "bad", file: "a.ts" },
        { level: "warn", code: "W1", message: "hmm" },
        { level: "info", code: "I1", message: "note" },
      ],
    }),
    plain,
  );
  expect(busy).toContain("Escalated permissions: cookies");
  expect(busy).toContain("Escalated host permissions: <all_urls>");
  expect(busy).toContain("Applied fixes: added tabs");
  expect(busy).toContain("✖ [E1] bad (a.ts)");
  expect(busy).toContain("! [W1] hmm");
  expect(busy).toContain("i [I1] note");
});

test("the migration check report shows blockers, warnings and the review checklist", () => {
  const text = formatCheckReport(
    asReport({
      ready: false,
      rootDir: "/p",
      entrypointsFound: ["a", "b"],
      blockers: ["no manifest"],
      warnings: ["old API"],
      needsManualReview: true,
      reviewChecklist: ["check icons"],
    }),
    plain,
  );
  expect(text).toContain("BLOCKED");
  expect(text).toContain("Entrypoints found: 2");
  expect(text).toContain("✖ no manifest");
  expect(text).toContain("! old API");
  expect(text).toContain("- check icons");
});

test("the parity report shows permission, file and size differences", () => {
  const text = formatParityReport(
    asReport({
      compatible: false,
      runtimeCompatible: false,
      expectedDir: "/e",
      actualDir: "/a",
      permissions: { added: ["tabs"], removed: ["storage"] },
      missingReferencedFiles: ["x.js"],
      files: { onlyInExpected: ["a"], onlyInActual: ["b", "c"], movedFiles: [{ expected: "o-1.js", actual: "o-2.js" }] },
      sizeDiffs: [{ file: "bg.js", deltaBytes: 2048 }, { file: "ui.js", deltaBytes: -1024 }],
    }),
    plain,
  );
  expect(text).toContain("DIFF");
  expect(text).toContain("+[tabs] -[storage]");
  expect(text).toContain("Missing referenced files: x.js");
  expect(text).toContain("o-1.js");
  expect(text).toContain("+2.0 KB");
  expect(text).toContain("-1.0 KB");
  expect(text).toContain("Only in expected: 1 file(s)");
  expect(text).toContain("Only in actual: 2 file(s)");
});

test("the determinism and smoke reports list what differs and each page", () => {
  const det = formatDeterminismReport(
    asReport({ deterministic: false, build1Count: 3, build2Count: 4, onlyInBuild1: ["a"], onlyInBuild2: ["b"], changedFiles: [{ path: "c", size1: 1, size2: 2 }] }),
    plain,
  );
  expect(det).toContain("NON-DETERMINISTIC");
  expect(det).toContain("only in build 1: a");
  expect(det).toContain("only in build 2: b");
  expect(det).toContain("changed: c (1B vs 2B)");
  const smoke = formatSmokeReport(
    asReport({ passed: false, popupJsBytes: 10, popupCssBytes: 5, fixture: { summary: ["loaded"] }, urls: [{ url: "https://a.test", passed: true, note: "ok" }, { url: "https://b.test", passed: false, note: "no match" }] }),
    plain,
  );
  expect(smoke).toContain("FAIL");
  expect(smoke).toContain("js=10B, css=5B");
  expect(smoke).toContain("PASS https://a.test: ok");
  expect(smoke).toContain("FAIL https://b.test: no match");
});

test("the size-cause section shows the biggest packages, or why it is unavailable", () => {
  expect(formatSizeCauses(asReport({ available: false, note: "no source maps" }))).toContain("no source maps");
  const text = formatSizeCauses(
    asReport({
      available: true,
      note: "from source maps",
      rows: [
        { name: "react", deltaBytes: 4096, expectedBytes: 0, actualBytes: 4096 },
        { name: "lodash", deltaBytes: -2048, expectedBytes: 2048, actualBytes: 0 },
      ],
    }),
  );
  expect(text).toContain("react (only in actual)");
  expect(text).toContain("lodash (only in expected)");
  expect(formatSizeCauses(asReport({ available: true, note: "n", rows: [] }))).toContain("none: both builds");
});
