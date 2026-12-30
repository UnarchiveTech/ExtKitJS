// `extkit audit --addon-lint`: runs Mozilla's `addons-linter`, the checker AMO's review runs, over the Firefox build and adds what it says to
// the audit. It is not a dependency of extkit: it is started through `bun x`, so it is fetched on the first use and only when asked for.
import type { AuditFinding, AuditReport } from "./index";

interface LinterMessage {
  code?: string;
  message?: string;
  description?: string;
  file?: string;
  line?: number | null;
}

interface LinterOutput {
  errors?: LinterMessage[];
  warnings?: LinterMessage[];
  notices?: LinterMessage[];
}

export const ADDON_LINT_CODE_PREFIX = "AMO_LINT_";

/** Turns the JSON `addons-linter --output json` prints into audit findings: its errors are errors, its warnings warnings, its notices info. */
export function parseAddonsLinterOutput(text: string): AuditFinding[] {
  let data: LinterOutput;
  try {
    data = JSON.parse(text) as LinterOutput;
  } catch {
    throw new Error("[extkit] addons-linter did not print JSON, so its result cannot be read.");
  }
  const finding = (level: AuditFinding["level"], m: LinterMessage): AuditFinding => {
    const description = (m.description ?? "").replace(/\s+/g, " ").trim();
    return {
      level,
      code: `${ADDON_LINT_CODE_PREFIX}${String(m.code ?? "UNKNOWN")}`,
      message: `${m.message ?? m.code ?? "addons-linter reported a problem"}${m.line ? ` (line ${m.line})` : ""}`,
      ...(m.file ? { file: m.file } : {}),
      ...(description ? { fix: description.length > 240 ? `${description.slice(0, 237)}...` : description } : {}),
    };
  };
  return [
    ...(data.errors ?? []).map((m) => finding("error", m)),
    ...(data.warnings ?? []).map((m) => finding("warn", m)),
    ...(data.notices ?? []).map((m) => finding("info", m)),
  ];
}

export type RunLinter = (dir: string) => Promise<string>;

/** Starts `addons-linter` on a build folder and returns what it printed. It exits with a failure code when it found errors, which is not a failure to run. */
export const runAddonsLinterProcess: RunLinter = async (dir) => {
  let proc;
  try {
    proc = Bun.spawn([process.execPath, "x", "addons-linter", dir, "--output", "json"], { stdout: "pipe", stderr: "pipe" });
  } catch (err) {
    throw new Error(`[extkit] Could not start addons-linter: ${(err as Error).message}`, { cause: err });
  }
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (!out.trim()) {
    throw new Error(`[extkit] addons-linter printed nothing. ${err.trim().split("\n").slice(-2).join(" ")}`.trim());
  }
  return out;
};

/** Adds addons-linter's findings to an audit report; the report is no longer ok when the linter found an error. */
export async function withAddonsLinter(
  report: AuditReport,
  firefoxDir: string,
  options: { strict?: boolean | undefined; run?: RunLinter } = {},
): Promise<AuditReport> {
  const findings = [...report.findings, ...parseAddonsLinterOutput(await (options.run ?? runAddonsLinterProcess)(firefoxDir))];
  return {
    ...report,
    findings,
    ok: !findings.some((f) => f.level === "error" || (options.strict && f.level === "warn")),
  };
}
