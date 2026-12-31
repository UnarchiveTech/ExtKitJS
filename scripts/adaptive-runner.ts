/**
 * Runs test files in parallel, as many at once as the machine can take. Each file is its own `bun test` process (browsers do not share a process anyway), a new
 * one starts only while fewer than `max` run and the one-minute load average per CPU is under 0.85, so a busy machine (another suite, a CI runner shared with
 * other jobs) gets fewer browsers instead of every launch slowing down and timing out. One file always runs, so the suite always moves on.
 *
 *   bun scripts/adaptive-runner.ts [--max N] file... [-- bun test options]
 *
 * `EXTKIT_TEST_JOBS` sets the most at once (default: half the CPUs, between 1 and 4).
 */
import { cpus, loadavg } from "node:os";

export const LOAD_LIMIT = 0.85;

export function defaultMax(cpuCount: number, env: Record<string, string | undefined> = process.env): number {
  const asked = Number(env.EXTKIT_TEST_JOBS);
  if (Number.isInteger(asked) && asked > 0) return asked;
  return Math.min(4, Math.max(1, Math.floor(cpuCount / 2)));
}

/** Whether one more file may start now. `load` is the one-minute load average (0 where the system has none, as on Windows). */
export function mayStart(running: number, max: number, load: number, cpuCount: number): boolean {
  if (running === 0) return true;
  if (running >= max) return false;
  return load / cpuCount < LOAD_LIMIT;
}

interface Result {
  file: string;
  code: number;
  output: string;
  ms: number;
}

async function runFile(file: string, extra: string[]): Promise<Result> {
  const started = Date.now();
  const proc = Bun.spawn([process.execPath, "test", file, ...extra], { stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { file, code, output: out + err, ms: Date.now() - started };
}

export async function runAdaptive(files: string[], extra: string[], max: number): Promise<number> {
  const queue = [...files];
  const running = new Set<Promise<void>>();
  let failed = 0;
  while (queue.length > 0 || running.size > 0) {
    if (queue.length > 0 && mayStart(running.size, max, loadavg()[0] ?? 0, cpus().length || 1)) {
      const file = queue.shift()!;
      const job: Promise<void> = runFile(file, extra).then((r) => {
        running.delete(job);
        if (r.code !== 0) failed++;
        console.log(`\n=== ${r.code === 0 ? "pass" : "FAIL"} ${r.file} (${(r.ms / 1000).toFixed(1)} s)`);
        console.log(r.code === 0 ? r.output.split("\n").filter((l) => /^ *\d+ (pass|fail|skip)/.test(l)).join("\n") : r.output);
      });
      running.add(job);
      // The load average moves slowly; leave it a moment to show the file just started before looking again.
      await Bun.sleep(1500);
      continue;
    }
    await Promise.race([...running, Bun.sleep(500)]);
  }
  console.log(`\n${files.length - failed} of ${files.length} files passed, up to ${max} at a time.`);
  return failed === 0 ? 0 : 1;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const extra = split < 0 ? [] : argv.slice(split + 1);
  const files: string[] = [];
  let max = defaultMax(cpus().length || 1);
  for (let i = 0; i < own.length; i++) {
    if (own[i] === "--max") max = Math.max(1, Number(own[++i]) || max);
    else files.push(own[i]!);
  }
  const code = await runAdaptive(files, extra, max);
  process.exit(code);
}
