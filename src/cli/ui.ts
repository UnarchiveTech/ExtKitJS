import type { SizeCauseReport } from "../quality/parity";
import type { AuditReport } from "../quality";
import { formatReleaseDiff } from "../quality/release-diff";
import type { MigrationCheckReport } from "../quality/check-wxt";
import type { DoctorReport } from "../quality/doctor";
import type { BuildParityReport, DeterministicBuildReport } from "../quality/parity";
import type { SmokeCheckResult } from "../quality/rehearsal";
import type { InitTemplate } from "../project/init";
import type { SourceFramework } from "../migrate/extensionjs-migrate";

export interface AnsiPalette {
  enabled: boolean;
  green: (s: string) => string;
  yellow: (s: string) => string;
  red: (s: string) => string;
  cyan: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
}

export function createAnsi(
  enabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
): AnsiPalette {
  const wrap = (code: string) => (s: string) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : s);
  return {
    enabled,
    green: wrap("32"),
    yellow: wrap("33"),
    red: wrap("31"),
    cyan: wrap("36"),
    dim: wrap("2"),
    bold: wrap("1"),
  };
}

export function shouldUseJson(jsonFlag: boolean, isTty = Boolean(process.stdout.isTTY)): boolean {
  return jsonFlag || !isTty;
}

export function printReport<T>(
  data: T,
  jsonFlag: boolean,
  renderTty: (data: T, ansi: AnsiPalette) => string,
  options: { isTty?: boolean; stream?: "stdout" | "stderr" } = {},
): void {
  const isTty = options.isTty ?? Boolean(process.stdout.isTTY);
  const log = options.stream === "stderr" ? console.error : console.log;
  if (shouldUseJson(jsonFlag, isTty)) {
    log(JSON.stringify(data, null, 2));
    return;
  }
  log(renderTty(data, createAnsi(isTty && !process.env.NO_COLOR)));
}

export interface InitTemplateChoice {
  key: string;
  template: InitTemplate;
  label: string;
  description: string;
}

export const INIT_TEMPLATE_CHOICES: InitTemplateChoice[] = [
  { key: "1", template: "vanilla-ts", label: "vanilla-ts", description: "Zero-framework TypeScript extension" },
  { key: "2", template: "react-ts", label: "react-ts", description: "React + TypeScript popup & options" },
  { key: "3", template: "vue-ts", label: "vue-ts", description: "Vue 3 + TypeScript SFC starter" },
  { key: "4", template: "svelte-ts", label: "svelte-ts", description: "Svelte + TypeScript starter" },
  { key: "5", template: "solid-ts", label: "solid-ts", description: "SolidJS + TypeScript starter" },
  { key: "6", template: "webmcp", label: "webmcp", description: "WebMCP AI-agent tools extension" },
  { key: "7", template: "workflow", label: "workflow", description: "ExtKit CI/release workflow starter" },
];

export interface InitWizardOptions {
  defaultDir: string;
  defaultTemplate?: InitTemplate;
  defaultNativeHost?: boolean;
  ask: (prompt: string) => Promise<string>;
  writeLine?: (line: string) => void;
  ansi?: AnsiPalette;
}

export interface InitWizardResult {
  dir: string;
  template: InitTemplate;
  nativeHost: boolean;
}

export async function runInitWizard(options: InitWizardOptions): Promise<InitWizardResult> {
  const c = options.ansi ?? createAnsi();
  const out = options.writeLine ?? ((line: string) => console.log(line));
  const defaultTemplate = options.defaultTemplate ?? "vanilla-ts";

  out("");
  out(c.bold(c.cyan("ExtKit Setup Wizard")));
  out(c.dim("Press Enter to accept the default shown in brackets.\n"));

  const dirAns = (await options.ask(`Project directory [${options.defaultDir}]: `)).trim();
  const dir = dirAns || options.defaultDir;

  out("\nAvailable templates:");
  for (const choice of INIT_TEMPLATE_CHOICES) {
    const marker = choice.template === defaultTemplate ? c.green("*") : " ";
    out(`  ${marker} [${c.cyan(choice.key)}] ${c.bold(choice.label.padEnd(11))} ${c.dim(choice.description)}`);
  }

  const defaultChoice = INIT_TEMPLATE_CHOICES.find((item) => item.template === defaultTemplate);
  const tplAns = (
    await options.ask(`Select template [${defaultChoice?.key ?? "1"} / ${defaultTemplate}]: `)
  )
    .trim()
    .toLowerCase();

  let template: InitTemplate = defaultTemplate;
  if (tplAns) {
    const matched = INIT_TEMPLATE_CHOICES.find(
      (item) => item.key === tplAns || item.template === tplAns,
    );
    if (!matched) {
      throw new Error(
        `Invalid template choice "${tplAns}". Expected 1-${INIT_TEMPLATE_CHOICES.length} or a template name.`,
      );
    }
    template = matched.template;
  }

  const defaultNh = options.defaultNativeHost ?? false;
  const nhAns = (await options.ask(`Include native messaging host scaffold? [${defaultNh ? "Y/n" : "y/N"}]: `))
    .trim()
    .toLowerCase();
  const nativeHost = nhAns ? nhAns === "y" || nhAns === "yes" : defaultNh;

  return { dir, template, nativeHost };
}

export function formatInitSuccess(
  res: { rootDir: string; template: InitTemplate; cdDir?: string | undefined },
  c: AnsiPalette = createAnsi(),
): string {
  const lines = [
    `${c.green("✔")} Initialized ${c.bold("extkit")} (${c.cyan(res.template)}) in ${c.bold(res.rootDir)}`,
    c.dim("  Next steps:"),
    ...(res.cdDir ? [c.dim(`    cd ${res.cdDir}`)] : []),
    c.dim("    bun install"),
    c.dim("    bun run dev"),
    c.dim("  Then open chrome://extensions, turn on Developer mode and load the dist/chrome-mv3 folder (or run with --open)."),
  ];
  return lines.join("\n");
}

export function formatDoctorReport(report: DoctorReport, c: AnsiPalette = createAnsi()): string {
  const statusBadge = report.ok ? c.green("PASS") : c.red("FAIL");
  const lines = [
    `${c.bold("ExtKit Doctor")} ${statusBadge} ${c.dim(`(Bun ${report.bunVersion}, ${report.platform})`)}`,
  ];
  for (const check of report.checks) {
    const icon =
      check.status === "pass"
        ? c.green("✔")
        : check.status === "warn"
          ? c.yellow("!")
          : c.red("✖");
    lines.push(`  ${icon} ${c.bold(check.name)}: ${check.message}`);
    if (check.fixed) lines.push(`    ${c.green("fixed")}`);
    if (check.fix) {
      lines.push(`    ${c.dim(`fix: ${check.fix}`)}`);
    }
  }
  return lines.join("\n");
}

export function formatAuditReport(report: AuditReport, c: AnsiPalette = createAnsi()): string {
  const badge = report.ok ? c.green("PASS") : c.red("FAIL");
  const lines = [
    `${c.bold("ExtKit Audit")} ${badge}`,
    `  ${c.dim("Declared permissions:")} ${report.declaredPermissions.join(", ") || "(none)"}`,
    `  ${c.dim("Detected APIs:")} ${report.detectedApis.join(", ") || "(none)"}`,
  ];
  if (report.escalatedPermissions.length > 0) {
    lines.push(`  ${c.red("Escalated permissions:")} ${report.escalatedPermissions.join(", ")}`);
  }
  if (report.escalatedHostPermissions.length > 0) {
    lines.push(`  ${c.red("Escalated host permissions:")} ${report.escalatedHostPermissions.join(", ")}`);
  }
  if (report.releaseDiff) {
    lines.push("", c.bold("Compared with the last release"), ...formatReleaseDiff(report.releaseDiff).split("\n").map((l) => `  ${l}`), "");
  }
  if (report.appliedFixes && report.appliedFixes.length > 0) {
    lines.push(`  ${c.green("Applied fixes:")} ${report.appliedFixes.join(", ")}`);
  }
  if (report.findings.length === 0) {
    lines.push(`  ${c.green("✔")} No audit findings.`);
  } else {
    for (const f of report.findings) {
      const icon =
        f.level === "error" ? c.red("✖") : f.level === "warn" ? c.yellow("!") : c.cyan("i");
      const loc = f.file ? c.dim(` (${f.file})`) : "";
      lines.push(`  ${icon} [${f.code}] ${f.message}${loc}`);
    }
  }
  return lines.join("\n");
}

export function formatCheckReport(report: MigrationCheckReport, c: AnsiPalette = createAnsi()): string {
  const badge = report.ready ? c.green("READY") : c.red("BLOCKED");
  const lines = [
    `${c.bold("ExtKit Migration Check")} ${badge} ${c.dim(`(${report.extensionRoot ?? report.rootDir})`)}`,
    `  ${c.dim("Entrypoints found:")} ${report.entrypointsFound.length}`,
  ];
  for (const b of report.blockers) {
    lines.push(`  ${c.red("✖")} ${b}`);
  }
  for (const w of report.warnings) {
    lines.push(`  ${c.yellow("!")} ${w}`);
  }
  if (report.needsManualReview && report.reviewChecklist.length > 0) {
    lines.push(`  ${c.cyan("Review checklist:")}`);
    for (const item of report.reviewChecklist) {
      lines.push(`    - ${item}`);
    }
  }
  return lines.join("\n");
}

export function formatParityReport(report: BuildParityReport, c: AnsiPalette = createAnsi()): string {
  const badge = report.compatible ? c.green("COMPATIBLE") : c.red("DIFF");
  const lines = [
    `${c.bold("ExtKit Parity")} ${badge}`,
    `  ${c.dim("Expected:")} ${report.expectedDir}`,
    `  ${c.dim("Actual:")}   ${report.actualDir}`,
    `  ${c.dim("Runtime compatible:")} ${report.runtimeCompatible ? c.green("yes") : c.red("no")}`,
  ];
  if (report.permissions.added.length > 0 || report.permissions.removed.length > 0) {
    lines.push(
      `  ${c.yellow("Permissions diff:")} +[${report.permissions.added.join(", ")}] -[${report.permissions.removed.join(", ")}]`,
    );
  }
  if (report.missingReferencedFiles.length > 0) {
    lines.push(`  ${c.red("Missing referenced files:")} ${report.missingReferencedFiles.join(", ")}`);
  }
  if (report.files.movedFiles?.length) {
    lines.push(`  ${c.dim("Same files under another name or hash:")} ${report.files.movedFiles.length} (for example ${report.files.movedFiles[0]!.expected} -> ${report.files.movedFiles[0]!.actual})`);
  }
  if (report.sizeDiffs?.length) {
    const kb = (n: number) => `${n >= 0 ? "+" : "-"}${(Math.abs(n) / 1024).toFixed(1)} KB`;
    lines.push(`  ${c.dim("Biggest size differences (actual against expected):")}`);
    for (const d of report.sizeDiffs.slice(0, 5)) lines.push(`    ${kb(d.deltaBytes).padStart(10)}  ${d.file}`);
  }
  if (report.files.onlyInExpected.length > 0) {
    lines.push(`  ${c.yellow("Only in expected:")} ${report.files.onlyInExpected.length} file(s)`);
  }
  if (report.files.onlyInActual.length > 0) {
    lines.push(`  ${c.cyan("Only in actual:")} ${report.files.onlyInActual.length} file(s)`);
  }
  return lines.join("\n");
}

/**
 * The files a migration changed, copied and removed. Most migrators report what they did as `actions` (create /
 * transform / copy) and not as file lists; without counting those the summary says "0 changed" for a project that was
 * rewritten.
 */
export function migrationFileLists(
  res: object,
  alsoChanged: string[] = [],
): { changedFiles: string[]; copiedFiles: string[]; removedFiles: string[] } {
  const r = res as {
    actions?: Array<{ kind: string; to: string; description?: string }>;
    changedFiles?: string[];
    copiedFiles?: string[];
    removedFiles?: string[];
  };
  const actions = r.actions ?? [];
  const isRemoval = (a: { description?: string }) => /^Remove /i.test(a.description ?? "");
  const unique = (items: string[]) => [...new Set(items)];
  return {
    changedFiles: unique([
      ...(r.changedFiles ?? []),
      ...actions.filter((a) => (a.kind === "create" || a.kind === "transform") && !isRemoval(a)).map((a) => a.to),
      ...alsoChanged,
    ]),
    copiedFiles: unique([...(r.copiedFiles ?? []), ...actions.filter((a) => a.kind === "copy").map((a) => a.to)]),
    removedFiles: unique([...(r.removedFiles ?? []), ...actions.filter(isRemoval).map((a) => a.to)]),
  };
}

export function formatMigrateReport(
  framework: SourceFramework,
  res: {
    dryRun?: boolean;
    changedFiles?: string[] | undefined;
    copiedFiles?: string[];
    removedFiles?: string[];
    warnings?: string[];
    manualSteps?: string[];
  },
  c: AnsiPalette = createAnsi(),
): string {
  const mode = res.dryRun ? c.yellow("DRY-RUN") : c.green("APPLIED");
  const lines = [`${c.bold(`ExtKit Migrate (${framework})`)} ${mode}`];
  const changed = res.changedFiles?.length ?? 0;
  const copied = res.copiedFiles?.length ?? 0;
  const removed = res.removedFiles?.length ?? 0;
  lines.push(`  ${c.dim("Files:")} ${changed} changed, ${copied} copied, ${removed} removed`);
  for (const w of res.warnings ?? []) {
    lines.push(`  ${c.yellow("!")} ${w}`);
  }
  for (const step of res.manualSteps ?? []) {
    lines.push(`  ${c.cyan("->")} ${step}`);
  }
  return lines.join("\n");
}

export function formatDeterminismReport(
  report: DeterministicBuildReport,
  c: AnsiPalette = createAnsi(),
): string {
  const badge = report.deterministic ? c.green("DETERMINISTIC") : c.red("NON-DETERMINISTIC");
  const lines = [
    `${c.bold("ExtKit Determinism")} ${badge}`,
    `  ${c.dim("Builds:")} ${report.build1Count} vs ${report.build2Count} files`,
  ];
  for (const f of report.onlyInBuild1) {
    lines.push(`  ${c.red("✖")} only in build 1: ${f}`);
  }
  for (const f of report.onlyInBuild2) {
    lines.push(`  ${c.red("✖")} only in build 2: ${f}`);
  }
  for (const ch of report.changedFiles) {
    lines.push(`  ${c.red("✖")} changed: ${ch.path} (${ch.size1}B vs ${ch.size2}B)`);
  }
  return lines.join("\n");
}

export function formatSmokeReport(report: SmokeCheckResult, c: AnsiPalette = createAnsi()): string {
  const badge = report.passed ? c.green("PASS") : c.red("FAIL");
  const lines = [
    `${c.bold("ExtKit Smoke Check")} ${badge}`,
    `  ${c.dim("Popup assets:")} js=${report.popupJsBytes}B, css=${report.popupCssBytes}B`,
  ];
  for (const line of report.fixture.summary) {
    lines.push(`  ${c.dim("-")} ${line}`);
  }
  for (const u of report.urls ?? []) {
    lines.push(`  ${u.passed ? c.green("PASS") : c.red("FAIL")} ${u.url}: ${u.note}`);
  }
  return lines.join("\n");
}

/** The `parity --why` section: packages that account for the size gap, biggest first. */
export function formatSizeCauses(report: SizeCauseReport): string {
  if (!report.available) return `\n  ${report.note}`;
  const kb = (n: number) => `${n >= 0 ? "+" : "-"}${(Math.abs(n) / 1024).toFixed(1)} KB`;
  const lines = ["", "  Size difference by package (actual against expected):"];
  for (const r of report.rows) lines.push(`    ${kb(r.deltaBytes).padStart(10)}  ${r.name}${r.expectedBytes === 0 ? " (only in actual)" : r.actualBytes === 0 ? " (only in expected)" : ""}`);
  if (report.rows.length === 0) lines.push("    none: both builds contain the same source per package");
  if (report.expectedScriptBytes !== undefined && report.actualScriptBytes !== undefined) {
    lines.push(`  Scripts with a source map: ${(report.expectedScriptBytes / 1024).toFixed(0)} KB expected, ${(report.actualScriptBytes / 1024).toFixed(0)} KB actual (${kb(report.actualScriptBytes - report.expectedScriptBytes)}). The rows above are the biggest shares of that difference; they can also add up to more than it, where one package grew and another shrank.`);
  }
  lines.push(`  ${report.note}`);
  return lines.join("\n");
}
