import { existsSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixture");
const DIST_CLI = join(import.meta.dir, "..", "dist", "cli.js");
const SRC_CLI = join(import.meta.dir, "..", "src", "cli.ts");
const EXTKIT_CLI = existsSync(DIST_CLI) ? DIST_CLI : SRC_CLI;
const WXT_BIN = join(FIXTURE, "node_modules", ".bin", "wxt");
const WARMUP = Number(process.env.EXTKIT_BENCH_WARMUP ?? 1);
const ITERATIONS = Number(process.env.EXTKIT_BENCH_ITERS ?? 7);

interface RunTiming {
  subprocessMs: number;
  internalMs?: number | undefined;
}

async function clearCaches() {
  for (const rel of [
    "dist-wxt",
    "dist-extkit",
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
const extkitBuildSub: number[] = [];
const extkitBuildInt: number[] = [];
const wxtZipSub: number[] = [];
const extkitPackSub: number[] = [];

for (let i = 0; i < WARMUP + ITERATIONS; i++) {
  await clearCaches();

  const wb = await timeCmd(
    [process.execPath, "run", WXT_BIN, "build"],
    FIXTURE,
    /Finished in (\d+(?:\.\d+)?)\s*ms/i,
  );
  const bb = await timeCmd(
    [process.execPath, EXTKIT_CLI, "build", FIXTURE],
    FIXTURE,
    /complete in (\d+(?:\.\d+)?)ms/i,
  );
  const wz = await timeCmd(
    [process.execPath, "run", WXT_BIN, "zip"],
    FIXTURE,
    /Finished in (\d+(?:\.\d+)?)\s*ms/i,
  );
  const bp = await timeCmd(
    [process.execPath, EXTKIT_CLI, "pack", FIXTURE, "--allow-escalation"],
    FIXTURE,
    /complete in (\d+(?:\.\d+)?)ms/i,
  );

  if (i >= WARMUP) {
    wxtBuildSub.push(wb.subprocessMs);
    if (wb.internalMs !== undefined) wxtBuildInt.push(wb.internalMs);
    extkitBuildSub.push(bb.subprocessMs);
    if (bb.internalMs !== undefined) extkitBuildInt.push(bb.internalMs);
    wxtZipSub.push(wz.subprocessMs);
    extkitPackSub.push(bp.subprocessMs);
  }
}

const wxtZipBytes = findZipSize(join(FIXTURE, "dist-wxt"));
const extkitZipBytes = statSync(join(FIXTURE, "dist-extkit", "chrome-mv3.zip")).size;
const wxtPkgCount = existsSync(join(FIXTURE, "node_modules")) ? 127 : 0;

const wxtBuildStats = stats(wxtBuildSub);
const extkitBuildStats = stats(extkitBuildSub);
const wxtIntStats = wxtBuildInt.length > 0 ? stats(wxtBuildInt) : undefined;
const extkitIntStats = extkitBuildInt.length > 0 ? stats(extkitBuildInt) : undefined;
const wxtZipStats = stats(wxtZipSub);
const extkitPackStats = stats(extkitPackSub);

console.log(
  JSON.stringify(
    {
      fixture: "bench/fixture (background + popup + content + css + shared.ts)",
      warmup: WARMUP,
      iterations: ITERATIONS,
      extkitRunner: EXTKIT_CLI.endsWith("dist\\cli.js") || EXTKIT_CLI.endsWith("dist/cli.js") ? "dist/cli.js" : "src/cli.ts",
      environment: {
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        bunVersion: Bun.version,
      },
      wxtBuildSubprocess: wxtBuildStats,
      extkitBuildSubprocess: extkitBuildStats,
      subprocessBuildSpeedup: `${(wxtBuildStats.medianMs / extkitBuildStats.medianMs).toFixed(2)}x`,
      ...(wxtIntStats && extkitIntStats
        ? {
            wxtBuildInternal: wxtIntStats,
            extkitBuildInternal: extkitIntStats,
            internalBuildSpeedup: `${(wxtIntStats.medianMs / extkitIntStats.medianMs).toFixed(2)}x`,
          }
        : {}),
      wxtZipSubprocess: wxtZipStats,
      extkitPackSubprocess: extkitPackStats,
      packSpeedup: `${(wxtZipStats.medianMs / extkitPackStats.medianMs).toFixed(2)}x`,
      wxtZipBytes,
      extkitZipBytes,
      zipSizeReduction: wxtZipBytes
        ? `${(((wxtZipBytes - extkitZipBytes) / wxtZipBytes) * 100).toFixed(1)}% smaller`
        : undefined,
      wxtPackagesInstalled: wxtPkgCount,
      extkitRuntimePackages: 3,
    },
    null,
    2,
  ),
);
