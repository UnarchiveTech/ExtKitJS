// `extkit loop`: one pass of build -> audit -> load in a real browser -> project tests, as one structured report.
// Built for AI agents and scripts: every problem is an entry in `issues` with a code, a message, and where it can,
// a file and the one-line fix, so the next step needs no log reading. Re-run it after each change.
import { existsSync } from "node:fs";
import { auditExtension } from "../quality";
import { buildExtension } from "../build";
import { resolveBrowserBinary } from "../browsers/browser";
import { runSmokeCheck } from "../quality/rehearsal";
import type { BrowserTarget, BuildFinding } from "../types";

export type LoopStepName = "build" | "audit" | "smoke" | "test";

export interface LoopIssue {
  step: LoopStepName;
  level: "error" | "warn" | "info";
  code: string;
  message: string;
  file?: string;
  /** One line saying what to change. */
  fix?: string;
}

export interface LoopStep {
  name: LoopStepName;
  status: "pass" | "fail" | "skipped";
  durationMs: number;
  /** Why a step was skipped, or one line about its result. */
  note?: string;
}

export interface LoopReport {
  /** True when no step failed. Warnings and info do not fail a loop. */
  ok: boolean;
  browser: BrowserTarget;
  outDir?: string;
  steps: LoopStep[];
  issues: LoopIssue[];
  /** What to do first: the fix of the first error, or a line saying nothing is left. */
  next: string;
}

export interface LoopOptions {
  browser?: BrowserTarget | undefined;
  manifestVersion?: 2 | 3 | undefined;
  /** Load the build in a real browser. "auto" (default): only when a browser is installed. */
  smoke?: boolean | "auto";
  /** Show the browser window for the smoke step. Default: headless. */
  headed?: boolean;
  /** Run the project's own test files with `bun test`. */
  tests?: boolean;
  /** Test files take this long at most (ms). */
  testTimeoutMs?: number;
  /** Replaces the browser run, for tests. */
  runSmoke?: typeof runSmokeCheck;
  /** Replaces `bun test`, for tests: returns its exit code and output. */
  runTests?: (rootDir: string, timeoutMs: number) => Promise<{ code: number; output: string; timedOut: boolean }>;
}

const firstLine = (text: string): string => text.split(/\r?\n/).find((l) => l.trim()) ?? text;

/**
 * The project's own `test` script when package.json has one (it may pass flags such as `--isolate`, a preload or a folder),
 * otherwise plain `bun test`. Plain `bun test` on a project that has its own script can report failures the script avoids.
 */
export async function testCommand(rootDir: string): Promise<string[]> {
  const pkg = (await Bun.file(`${rootDir}/package.json`).json().catch(() => undefined)) as { scripts?: Record<string, unknown> } | undefined;
  const script = pkg?.scripts?.["test"];
  const real = typeof script === "string" && script.trim() !== "" && !/no test specified/i.test(script);
  return real ? [process.execPath, "run", "test"] : [process.execPath, "test"];
}

export async function spawnBunTest(rootDir: string, timeoutMs: number): Promise<{ code: number; output: string; timedOut: boolean }> {
  // Its own process group on macOS and Linux, so a timeout can stop `bun run test` and the test runner it started,
  // not only the first of them (the runner would keep the output pipes open and the wait below would never end).
  const grouped = process.platform !== "win32";
  const proc = Bun.spawn(await testCommand(rootDir), {
    cwd: rootDir,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CI: "1", NODE_ENV: "test" },
    ...(grouped ? { detached: true } : {}),
  });
  let timedOut = false;
  const stop = () => {
    try {
      if (grouped) process.kill(-proc.pid, "SIGKILL");
      else proc.kill();
    } catch {
      proc.kill();
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  let out = "";
  let err = "";
  const reading = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]).then(([o, e]) => {
    out = o;
    err = e;
  });
  const code = await proc.exited;
  // After a timeout, give the pipes a moment to drain, then move on whatever still holds them.
  await Promise.race([reading, Bun.sleep(timedOut ? 1000 : 60_000 * 60)]);
  clearTimeout(timer);
  return { code, output: `${out}\n${err}`, timedOut };
}

async function hasTestFiles(rootDir: string): Promise<boolean> {
  // Bun's runner finds `.test`, `_test`, `.spec` and `_spec` files, in every module flavour.
  const glob = new Bun.Glob("**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}");
  for await (const rel of glob.scan({ cwd: rootDir, onlyFiles: true })) {
    const norm = rel.replaceAll("\\", "/");
    if (!norm.includes("node_modules/") && !norm.startsWith(".extension/") && !norm.startsWith("dist/") && !norm.startsWith(".extkit/")) return true;
  }
  return false;
}

export async function runAgentLoop(rootDir: string, options: LoopOptions = {}): Promise<LoopReport> {
  const browser = options.browser ?? "chrome";
  const steps: LoopStep[] = [];
  const issues: LoopIssue[] = [];
  const timed = async <T>(name: LoopStepName, fn: () => Promise<{ status: LoopStep["status"]; note?: string; value?: T }>): Promise<T | undefined> => {
    const started = performance.now();
    const res = await fn();
    steps.push({ name, status: res.status, durationMs: Math.round(performance.now() - started), ...(res.note ? { note: res.note } : {}) });
    return res.value;
  };

  // 1. Build. A build that throws is the one issue; nothing after it can run.
  const built = await timed("build", async () => {
    try {
      const res = await buildExtension(rootDir, { browser, ...(options.manifestVersion ? { manifestVersion: options.manifestVersion } : {}) });
      const findings = res.checksDone ? await res.checksDone : (res.findings ?? []);
      for (const f of findings) issues.push({ step: "build", level: f.level, code: f.code, message: f.message, ...(f.file ? { file: f.file } : {}), ...(f.fix ? { fix: f.fix } : {}) });
      const errors = findings.filter((f) => f.level === "error").length;
      return { status: errors > 0 ? "fail" : "pass", note: `${res.outputs.length} files in ${res.outDir}`, value: res } as const;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failing = (err as { findings?: BuildFinding[] } | undefined)?.findings;
      if (Array.isArray(failing) && failing.length > 0) {
        // The build stopped on its own checks: report each one, with its fix, instead of the summary line.
        for (const f of failing) issues.push({ step: "build", level: f.level, code: f.code, message: f.message, ...(f.file ? { file: f.file } : {}), ...(f.fix ? { fix: f.fix } : {}) });
        return { status: "fail", note: `${failing.length} check${failing.length === 1 ? "" : "s"} failed` } as const;
      }
      issues.push({ step: "build", level: "error", code: "BUILD_FAILED", message: firstLine(message), fix: "Fix the error above and run the loop again." });
      return { status: "fail", note: "the build did not finish" } as const;
    }
  });

  // 2. Audit: permissions, store rules, manifest.
  if (built) {
    await timed("audit", async () => {
      try {
        const report = await auditExtension(rootDir, { browser, ...(options.manifestVersion ? { manifestVersion: options.manifestVersion } : {}) });
        // Build-time checks already reported their findings; keep each code+file+message once.
        const seen = new Set(issues.map((i) => `${i.code}|${i.file ?? ""}|${i.message}`));
        for (const f of report.findings) {
          if (seen.has(`${f.code}|${f.file ?? ""}|${f.message}`)) continue;
          issues.push({ step: "audit", level: f.level, code: f.code, message: f.message, ...(f.file ? { file: f.file } : {}), ...(f.fix ? { fix: f.fix } : {}) });
        }
        return { status: report.findings.some((f) => f.level === "error") ? "fail" : "pass" } as const;
      } catch (err) {
        issues.push({ step: "audit", level: "error", code: "AUDIT_FAILED", message: firstLine(err instanceof Error ? err.message : String(err)) });
        return { status: "fail" } as const;
      }
    });
  } else {
    steps.push({ name: "audit", status: "skipped", durationMs: 0, note: "needs a finished build" });
  }

  // 3. Load the build in a real browser.
  const wantSmoke = options.smoke ?? "auto";
  if (!built || wantSmoke === false) {
    steps.push({ name: "smoke", status: "skipped", durationMs: 0, note: wantSmoke === false ? "switched off" : "needs a finished build" });
  } else {
    let hasBrowser = true;
    if (wantSmoke === "auto" && !options.runSmoke) {
      try {
        hasBrowser = Boolean(resolveBrowserBinary(browser));
      } catch {
        hasBrowser = false;
      }
    }
    if (!hasBrowser) {
      steps.push({ name: "smoke", status: "skipped", durationMs: 0, note: `no ${browser} browser found; run \`extkit install-browser ${browser === "firefox" ? "firefox" : "chrome"}\` or pass --smoke to require one` });
    } else {
      await timed("smoke", async () => {
        try {
          const smoke = await (options.runSmoke ?? runSmokeCheck)(built.outDir, { browser, headed: options.headed });
          const errors = [...new Set([...smoke.fixture.expected.errors, ...smoke.fixture.actual.errors])];
          for (const e of errors) issues.push({ step: "smoke", level: "error", code: "BROWSER_ERROR", message: firstLine(e) });
          if (!smoke.passed && errors.length === 0) {
            for (const line of smoke.fixture.summary.filter((l) => /fail|not|no /i.test(l))) issues.push({ step: "smoke", level: "error", code: "SMOKE_FAILED", message: line });
            if (!issues.some((i) => i.step === "smoke")) issues.push({ step: "smoke", level: "error", code: "SMOKE_FAILED", message: "The extension did not behave as expected in the browser." });
          }
          return {
            status: smoke.passed ? "pass" : "fail",
          } as const;
        } catch (err) {
          issues.push({ step: "smoke", level: "error", code: "SMOKE_FAILED", message: firstLine(err instanceof Error ? err.message : String(err)) });
          return { status: "fail" } as const;
        }
      });
    }
  }

  // 4. The project's own tests.
  if (!options.tests) {
    steps.push({ name: "test", status: "skipped", durationMs: 0, note: "switched off" });
  } else if (!existsSync(rootDir) || !(await hasTestFiles(rootDir))) {
    steps.push({ name: "test", status: "skipped", durationMs: 0, note: "no test files" });
  } else {
    await timed("test", async () => {
      const timeoutMs = options.testTimeoutMs ?? 120_000;
      const res = await (options.runTests ?? spawnBunTest)(rootDir, timeoutMs);
      if (res.timedOut) {
        issues.push({ step: "test", level: "error", code: "TEST_TIMEOUT", message: `The tests took longer than ${Math.round(timeoutMs / 1000)}s and were stopped.` });
        return { status: "fail" } as const;
      }
      if (res.code === 0) return { status: "pass" } as const;
      const failing = res.output.split(/\r?\n/).filter((l) => l.startsWith("(fail)")).map((l) => l.replace(/^\(fail\)\s*/, "").replace(/\s*\[[\d.]+ms\]\s*$/, ""));
      if (failing.length === 0) issues.push({ step: "test", level: "error", code: "TEST_FAILED", message: `the tests exited with ${res.code}: ${firstLine(res.output.trim().split(/\r?\n/).slice(-3).join("\n"))}` });
      for (const name of failing) issues.push({ step: "test", level: "error", code: "TEST_FAILED", message: name });
      return { status: "fail", note: `${failing.length} failing` } as const;
    });
  }

  const ok = steps.every((s) => s.status !== "fail");
  const firstError = issues.find((i) => i.level === "error");
  return {
    ok,
    browser,
    ...(built ? { outDir: built.outDir } : {}),
    steps,
    issues,
    next: ok ? "Nothing to fix." : (firstError?.fix ?? (firstError ? `Fix ${firstError.code}: ${firstError.message}` : "See the failed steps.")),
  };
}

export function formatLoopReport(report: LoopReport, c: { bold(s: string): string; green(s: string): string; red(s: string): string; yellow(s: string): string; dim(s: string): string }): string {
  const lines = [`${c.bold("ExtKit Loop")} ${report.ok ? c.green("PASS") : c.red("FAIL")} ${c.dim(`(${report.browser})`)}`];
  for (const s of report.steps) {
    const mark = s.status === "pass" ? c.green("ok  ") : s.status === "fail" ? c.red("FAIL") : c.dim("skip");
    lines.push(`  ${mark} ${s.name}${s.note ? c.dim(` - ${s.note}`) : ""}`);
  }
  for (const i of report.issues.filter((x) => x.level !== "info")) {
    const tag = i.level === "error" ? c.red(i.code) : c.yellow(i.code);
    lines.push(`  ${tag} ${i.message}${i.file ? c.dim(` (${i.file})`) : ""}${i.fix ? `\n      ${c.dim(`fix: ${i.fix}`)}` : ""}`);
  }
  lines.push(`  ${c.bold("next:")} ${report.next}`);
  return lines.join("\n");
}
