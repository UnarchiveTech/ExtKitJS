/**
 * Runs test files in parallel, as many at once as the machine can take (the same runner as `extkit test --parallel`, in src/testing/parallel-runner.ts).
 *
 *   bun scripts/adaptive-runner.ts [--max N] [--serial pattern] [--failed] [--changed] file... [-- bun test options]
 *
 * `EXTKIT_TEST_JOBS` sets the most at once (default: half the CPUs, between 1 and 4).
 */
import { cpus } from "node:os";
import { defaultMax, runTestFiles } from "../src/testing/parallel-runner";

export { LOAD_LIMIT, defaultMax, mayStart } from "../src/testing/parallel-runner";

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const extra = split < 0 ? [] : argv.slice(split + 1);
  const files: string[] = [];
  const serial: string[] = [];
  let max = defaultMax(cpus().length || 1);
  let failed = false;
  let skipUnchanged = false;
  for (let i = 0; i < own.length; i++) {
    if (own[i] === "--max") max = Math.max(1, Number(own[++i]) || max);
    else if (own[i] === "--serial") serial.push(own[++i] ?? "");
    else if (own[i] === "--failed") failed = true;
    else if (own[i] === "--changed") skipUnchanged = true;
    else files.push(own[i]!);
  }
  const result = await runTestFiles({ root: process.cwd(), files, extra, max, serial, failed, skipUnchanged });
  process.exit(result.code);
}
