import { cpus } from "node:os";
import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { evaluateGates, parseRun, renderHistory, renderSummary, type CiRun } from "./ci-lib";

/**
 * The scheduled benchmark run (.github/workflows/benchmarks.yml).
 *
 *   bun bench/ci.ts run <out-dir>                    run every benchmark, write run.json and summary.md, exit 1 if a gate fails
 *   bun bench/ci.ts publish <run-dir> <branch-dir>   add a finished run to the results branch (results/, HISTORY.md)
 *
 * `run` installs the competitors (into bench fixtures and temporary folders), so it needs the network and a few
 * minutes. Needs `bun run build:cli` first, and the WXT and Plasmo fixtures installed (`bun install --cwd bench/fixture`).
 */
const HERE = import.meta.dir;
const [mode, a, b] = Bun.argv.slice(2);

async function sh(cmd: string[], env: Record<string, string>): Promise<void> {
  console.log(`\n$ ${cmd.join(" ")}`);
  const proc = Bun.spawn(cmd, { cwd: join(HERE, ".."), env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd.join(" ")} exited with ${code}`);
}

async function readJson(path: string): Promise<unknown> {
  return existsSync(path) ? JSON.parse(await Bun.file(path).text()) : undefined;
}

async function run(outDir: string): Promise<void> {
  const out = resolve(outDir);
  await mkdir(out, { recursive: true });
  const iterations = process.env.BENCH_ITERATIONS ?? "5";
  const env = { BENCH_ITERATIONS: iterations, BENCH_RESULTS_DIR: out };
  // A suite that fails to run is left out of run.json, and the gates then say it was not measured.
  const suites: Array<[string, string[]]> = [
    ["compare-all", ["bun", "run", "bench/compare-all.bench.ts", "--install"]],
    ["frameworks", ["bun", "run", "bench/frameworks-vs-extkit.bench.ts", "--install"]],
    ["toolbox", ["bun", "run", "bench/toolbox-vs-extkit.bench.ts", "--install"]],
    ["case-studies", ["bun", "run", "bench/case-study.ts"]],
    ["dev-save", ["bun", "run", "bench/rebuild.bench.ts"]],
  ];
  const errors: string[] = [];
  for (const [name, cmd] of suites) {
    try {
      await sh(cmd, env);
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const sha =
    process.env.GITHUB_SHA ?? Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: join(HERE, "..") }).stdout.toString().trim();
  const cpu = cpus();
  const runFile = {
    meta: {
      date: new Date().toISOString().slice(0, 10),
      sha,
      bun: Bun.version,
      iterations: Number(iterations),
      runner: { os: process.platform, arch: process.arch, cpu: cpu[0]?.model ?? "unknown", cpus: cpu.length },
    },
    compareAll: await readJson(join(out, "compare-all.json")),
    frameworks: await readJson(join(out, "frameworks.json")),
    toolbox: await readJson(join(out, "toolbox.json")),
    caseStudies: await readJson(join(out, "case-studies.json")),
    devSave: await readJson(join(out, "dev-save.json")),
  };
  const parsed = parseRun(runFile);
  const failures = [...errors, ...evaluateGates(parsed)];
  await Bun.write(join(out, "run.json"), JSON.stringify(runFile, null, 2) + "\n");
  await Bun.write(join(out, "summary.md"), renderSummary(parsed, failures));
  console.log("\n" + renderSummary(parsed, failures));
  if (failures.length) process.exit(1);
}

export async function publish(runDir: string, branchDir: string): Promise<void> {
  const parsed = parseRun(await readJson(join(resolve(runDir), "run.json")));
  const results = join(resolve(branchDir), "results");
  await mkdir(results, { recursive: true });
  const file = `${parsed.meta.date}-${parsed.meta.sha.slice(0, 7)}.json`;
  const text = JSON.stringify(parsed, null, 2) + "\n";
  await Bun.write(join(results, file), text);
  await Bun.write(join(results, "latest.json"), text);
  await Bun.write(join(resolve(branchDir), "latest.md"), renderSummary(parsed, evaluateGates(parsed)));
  const runs: CiRun[] = [];
  for (const name of readdirSync(results)) {
    if (/^\d{4}-\d{2}-\d{2}-[0-9a-f]+\.json$/.test(name)) runs.push(parseRun(await readJson(join(results, name))));
  }
  await Bun.write(join(resolve(branchDir), "HISTORY.md"), renderHistory(runs));
  console.log(`Published ${file}; ${runs.length} run(s) in the history.`);
}

if (import.meta.main) {
  if (mode === "run" && a) await run(a);
  else if (mode === "publish" && a && b) await publish(a, b);
  else {
    console.error("usage: bun bench/ci.ts run <out-dir> | publish <run-dir> <branch-dir>");
    process.exit(2);
  }
}
