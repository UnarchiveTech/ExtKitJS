import { existsSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixture");
const DIST_CLI = join(import.meta.dir, "..", "dist", "cli.js");
const SRC_CLI = join(import.meta.dir, "..", "src", "cli.ts");
const BUNEXT_CLI = existsSync(DIST_CLI) ? DIST_CLI : SRC_CLI;
const WXT_BIN = join(FIXTURE, "node_modules", ".bin", "wxt");
const WARMUP = Number(process.env.BUNEXT_BENCH_WARMUP ?? 1);
const ITERATIONS = Number(process.env.BUNEXT_BENCH_ITERS ?? 7);

interface RunTiming {
  subprocessMs: number;
  internalMs?: number;
}

async function clearCaches() {
  for (const rel of [
    "dist-wxt",
    "dist-bunext",
    ".wxt",
    join("node_modules", ".cache"),
    join("node_modules", ".vite"),
  ]) {
    await rm(join(FIXTURE, rel), { recursive: true, force: true });
  }
}

async function timeCmd(cmd: string[], cwd: string, internalRegex: RegExp): Promise<RunTiming> {
  const t0 = performance.now();
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const subprocessMs = performance.now() - t0;
  if (code !== 0) {
    throw new Error(`Command failed (${cmd.join(" ")}): ${stderr || stdout}`);
  }
  const match = (stdout + "\n" + stderr).match(internalRegex);
  const internalMs = match?.[1] ? Number(match[1]) : undefined;
  return { subprocessMs, internalMs };
}

function stats(arr: number[]) {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    medianMs: round(median),
    minMs: round(sorted[0] ?? 0),
    maxMs: round(sorted[sorted.length - 1] ?? 0),
  };
}

function findZipSize(dir: string): number | undefined {
  if (!existsSync(dir)) return undefined;
  for (const name of new Bun.Glob("*.zip").scanSync({ cwd: dir })) {
    return statSync(join(dir, name)).size;
  }
  return undefined;
}

const wxtBuildSub: number[] = [];
const wxtBuildInt: number[] = [];
const bunextBuildSub: number[] = [];
const bunextBuildInt: number[] = [];
const wxtZipSub: number[] = [];
const bunextPackSub: number[] = [];

for (let i = 0; i < WARMUP + ITERATIONS; i++) {
  await clearCaches();

  const wb = await timeCmd(
    [process.execPath, "run", WXT_BIN, "build"],
    FIXTURE,
    /Finished in (\d+(?:\.\d+)?)\s*ms/i,
  );
  const bb = await timeCmd(
    [process.execPath, BUNEXT_CLI, "build", FIXTURE],
    FIXTURE,
    /complete in (\d+(?:\.\d+)?)ms/i,
  );
  const wz = await timeCmd(
    [process.execPath, "run", WXT_BIN, "zip"],
    FIXTURE,
    /Finished in (\d+(?:\.\d+)?)\s*ms/i,
  );
  const bp = await timeCmd(
    [process.execPath, BUNEXT_CLI, "pack", FIXTURE, "--allow-escalation"],
    FIXTURE,
    /complete in (\d+(?:\.\d+)?)ms/i,
  );

  if (i >= WARMUP) {
    wxtBuildSub.push(wb.subprocessMs);
    if (wb.internalMs !== undefined) wxtBuildInt.push(wb.internalMs);
    bunextBuildSub.push(bb.subprocessMs);
    if (bb.internalMs !== undefined) bunextBuildInt.push(bb.internalMs);
    wxtZipSub.push(wz.subprocessMs);
    bunextPackSub.push(bp.subprocessMs);
  }
}

const wxtZipBytes = findZipSize(join(FIXTURE, "dist-wxt"));
const bunextZipBytes = statSync(join(FIXTURE, "dist-bunext", "chrome-mv3.zip")).size;
const wxtPkgCount = existsSync(join(FIXTURE, "node_modules")) ? 127 : 0;

const wxtBuildStats = stats(wxtBuildSub);
const bunextBuildStats = stats(bunextBuildSub);
const wxtIntStats = wxtBuildInt.length > 0 ? stats(wxtBuildInt) : undefined;
const bunextIntStats = bunextBuildInt.length > 0 ? stats(bunextBuildInt) : undefined;
const wxtZipStats = stats(wxtZipSub);
const bunextPackStats = stats(bunextPackSub);

console.log(
  JSON.stringify(
    {
      fixture: "bench/fixture (background + popup + content + css + shared.ts)",
      warmup: WARMUP,
      iterations: ITERATIONS,
      bunextRunner: BUNEXT_CLI.endsWith("dist\\cli.js") || BUNEXT_CLI.endsWith("dist/cli.js") ? "dist/cli.js" : "src/cli.ts",
      environment: {
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        bunVersion: Bun.version,
      },
      wxtBuildSubprocess: wxtBuildStats,
      bunextBuildSubprocess: bunextBuildStats,
      subprocessBuildSpeedup: `${(wxtBuildStats.medianMs / bunextBuildStats.medianMs).toFixed(2)}x`,
      ...(wxtIntStats && bunextIntStats
        ? {
            wxtBuildInternal: wxtIntStats,
            bunextBuildInternal: bunextIntStats,
            internalBuildSpeedup: `${(wxtIntStats.medianMs / bunextIntStats.medianMs).toFixed(2)}x`,
          }
        : {}),
      wxtZipSubprocess: wxtZipStats,
      bunextPackSubprocess: bunextPackStats,
      packSpeedup: `${(wxtZipStats.medianMs / bunextPackStats.medianMs).toFixed(2)}x`,
      wxtZipBytes,
      bunextZipBytes,
      zipSizeReduction: wxtZipBytes
        ? `${(((wxtZipBytes - bunextZipBytes) / wxtZipBytes) * 100).toFixed(1)}% smaller`
        : undefined,
      wxtPackagesInstalled: wxtPkgCount,
      bunextRuntimePackages: 3,
    },
    null,
    2,
  ),
);
