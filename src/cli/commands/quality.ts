// `extkit audit|doctor|check|inspect|parity|rehearse|upgrade-rehearse|smoke|verify-determinism`: split out of cli.ts.
import { auditExtension, generateReviewerNotes } from "../../quality";
import { withAddonsLinter } from "../../quality/addons-linter";
import { buildExtension } from "../../build";
import { checkWxtProject } from "../../quality/check-wxt";
import { compareBuildOutputs, inspectEntrypoint, verifyDeterministicBuild } from "../../quality/parity";
import { existsSync } from "node:fs";
import { formatAuditReport, formatCheckReport, formatDeterminismReport, formatDoctorReport, formatParityReport, formatSmokeReport, printReport } from "../ui";
import { join, resolve } from "node:path";
import { loadConfig } from "../../config";
import { formatLoopReport, runAgentLoop } from "../../mcp/agent-loop";
import { rehearseMigration, rehearseUpgrade, runSmokeCheck } from "../../quality/rehearsal";
import { explainSizeByPackage } from "../../quality/parity";
import { formatPerfReport, runPerf } from "../../quality/perf";
import { analyzeTabTax, formatTabTaxReport } from "../../build/tab-tax";
import { runSwTortureCheck } from "../../testing/sw-torture";
import { formatSizeCauses } from "../ui";
import { runDoctor } from "../../quality/doctor";
import type { CliContext } from "./context";

export async function runAudit(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, prevManifestPath, baselinePath, strict, json, fix, shrink, reviewerNotes, addonLint } = ctx;
  // addons-linter checks a Firefox build, so --addon-lint audits for Firefox unless another browser was named.
  const auditBrowser = browser ?? (addonLint ? ("firefox" as const) : undefined);
  let report = await auditExtension(targetDir, {
    browser: auditBrowser,
    manifestVersion,
    prevManifestPath,
    strict,
    baselinePath,
    fix,
    shrink,
  });
  if (addonLint) {
    const outDir = (await loadConfig(targetDir, { browser: auditBrowser ?? "firefox", manifestVersion })).outDir;
    report = await withAddonsLinter(report, outDir, { strict });
  }
  printReport(report, json, (data, ansi) => formatAuditReport(data, ansi));
  if (reviewerNotes) {
    const notes = generateReviewerNotes(report);
    const notesPath = join(targetDir, "REVIEWER_NOTES.md");
    await Bun.write(notesPath, notes);
    console.log(`Wrote reviewer notes -> ${notesPath}`);
  }
  if (!report.ok) process.exit(1);
  return;
}

export async function runDoctorCommand(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json, fix } = ctx;
  const report = await runDoctor(targetDir, { browser, manifestVersion, fix });
  printReport(report, json, (data, ansi) => formatDoctorReport(data, ansi));
  if (!report.ok) process.exit(1);
  return;
}

export async function runCheckWxt(ctx: CliContext): Promise<void> {
  const { targetDir, json } = ctx;
  const report = await checkWxtProject(targetDir);
  printReport(report, json, (data, ansi) => formatCheckReport(data, ansi));
  if (!report.ready) process.exit(1);
  return;
}

export async function runInspect(ctx: CliContext): Promise<void> {
  const { positionals, browser, manifestVersion } = ctx;
  const query = positionals[0];
  if (!query) {
    console.error("Usage: extkit inspect <entrypoint> [dir]");
    process.exit(2);
  }
  const dir = positionals[1] ? resolve(positionals[1]) : process.cwd();
  const info = await inspectEntrypoint(dir, query, { browser, manifestVersion });
  console.log(JSON.stringify(info, null, 2));
  return;
}

export async function runParity(ctx: CliContext): Promise<void> {
  const { positionals, browser, manifestVersion, json } = ctx;
  const expectedDir = positionals[0];
  if (!expectedDir) {
    console.error("Usage: extkit parity <wxtOutDir> [extkitOutDir]");
    process.exit(2);
  }
  const actualDir =
    positionals[1] ?? (await loadConfig(process.cwd(), { browser, manifestVersion })).outDir;
  const report = await compareBuildOutputs(expectedDir, actualDir);
  // --why: which packages account for the size difference (needs source maps in both builds).
  const why = ctx.why ? await explainSizeByPackage(expectedDir, actualDir) : undefined;
  printReport(why ? { ...report, why } : report, json, (data, ansi) => formatParityReport(data, ansi) + (why ? formatSizeCauses(why) : ""));
  if (!report.compatible) process.exit(1);
  return;
}

export async function runRehearse(ctx: CliContext): Promise<void> {
  const { positionals, browser } = ctx;
  const expectedDir = positionals[0];
  const actualDir = positionals[1];
  if (!expectedDir || !actualDir) {
    console.error("Usage: extkit rehearse <wxtOutDir> <extkitOutDir> [--browser chrome|firefox]");
    process.exit(2);
  }
  const report = await rehearseMigration(expectedDir, actualDir, { browser });
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(1);
  return;
}

export async function runUpgradeRehearse(ctx: CliContext): Promise<void> {
  const { positionals, browser, strict } = ctx;
  const prevDir = positionals[0];
  const nextDir = positionals[1];
  if (!prevDir || !nextDir) {
    console.error("Usage: extkit upgrade-rehearse <prevOutDir|prev.zip|prev.xpi> <nextOutDir> [--browser chrome|firefox] [--strict]");
    process.exit(2);
  }
  const report = await rehearseUpgrade(prevDir, nextDir, { browser, failOnNewWarning: strict });
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(1);
  return;
}

/** `extkit loop`: build, audit, load in a browser and run the project's tests, as one report. */
export async function runLoop(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json, smokeFlag, testsFlag, headed } = ctx;
  const report = await runAgentLoop(targetDir, {
    browser,
    manifestVersion,
    smoke: smokeFlag ?? "auto",
    tests: testsFlag ?? true,
    headed,
  });
  printReport(report, json, (data, ansi) => formatLoopReport(data, ansi));
  if (!report.ok) process.exit(1);
}

export async function runSmoke(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json, killSw } = ctx;
  const builtDir = existsSync(join(targetDir, "manifest.json"))
    ? targetDir
    : (await buildExtension(targetDir, { browser, manifestVersion })).outDir;
  const smoke = await runSmokeCheck(builtDir, { browser, headed: ctx.headed, urls: ctx.smokeUrls, hostMap: ctx.hostMap });
  if (killSw) {
    const swTorture = await runSwTortureCheck(builtDir, { browser, headed: ctx.headed });
    const passed = smoke.passed && swTorture.passed;
    printReport(
      { ...smoke, passed, swTorture },
      json,
      (data, ansi) =>
        `${formatSmokeReport(data, ansi)}\n  SW sleep/wake: ${swTorture.passed ? "PASS" : "FAIL"} (killed=${swTorture.killed}, woke=${swTorture.woke}${swTorture.wakeMs !== undefined ? `, ${swTorture.wakeMs} ms` : ""})${swTorture.errors.length ? `\n    ${swTorture.errors.join("\n    ")}` : ""}`,
    );
    if (!passed) process.exit(1);
    return;
  }
  printReport(smoke, json, (data, ansi) => formatSmokeReport(data, ansi));
  if (!smoke.passed) process.exit(1);
  return;
}

export async function runVerifyDeterminism(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json } = ctx;
  const det = await verifyDeterministicBuild(targetDir, { browser, manifestVersion });
  printReport(det, json, (data, ansi) => formatDeterminismReport(data, ansi));
  if (!det.deterministic) process.exit(1);
  return;
}

/** `extkit perf [dir] [--baseline <dir>] [--runs n] [--tax]`: startup timing or per-surface Tab Tax advisor. */
export async function runPerfCommand(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json, tax } = ctx;
  const builtDir = existsSync(join(targetDir, "manifest.json"))
    ? targetDir
    : (await buildExtension(targetDir, { browser, manifestVersion })).outDir;
  if (tax) {
    const manifest = (await Bun.file(join(builtDir, "manifest.json")).json()) as Record<string, unknown>;
    const report = analyzeTabTax({ outDir: builtDir, manifest });
    printReport(report, json, (data) => formatTabTaxReport(data));
    return;
  }
  const report = await runPerf(builtDir, { baseline: ctx.baselinePath, runs: ctx.perfRuns, browser });
  printReport(report, json, (data) => formatPerfReport(data));
}
