// WXT (on Node and on Bun) against extkit on a heavy project: ~1 MB of output from React, recharts, react-router,
// react-query, date-fns, lodash-es and zod, plus 150 small components. Shows how the gap changes with project size
// (see bench/BENCHMARK.md). Setup: `cd bench/fixture-heavy && bun install`. Run: `bun run bench:heavy`.
import { existsSync, statSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const FIXTURE = join(import.meta.dir, "fixture-heavy");
const DIST_CLI = join(import.meta.dir, "..", "dist", "cli.js");
const SRC_CLI = join(import.meta.dir, "..", "src", "cli.ts");
const EXTKIT_CLI = existsSync(DIST_CLI) ? DIST_CLI : SRC_CLI;
const WXT_JS = join(FIXTURE, "node_modules", "wxt", "bin", "wxt.mjs");
const WARMUP = Number(process.env.EXTKIT_BENCH_WARMUP ?? 1);
const ITERATIONS = Number(process.env.EXTKIT_BENCH_ITERS ?? 5);

if (!existsSync(WXT_JS)) {
  console.error("Run `cd bench/fixture-heavy && bun install` first.");
  process.exit(1);
}
const nodePath = Bun.which("node");

async function clearCaches() {
  for (const rel of ["dist-wxt", "dist-extkit", ".wxt", ".output", ".extkit", ".extension", "node_modules/.cache", "node_modules/.vite"]) {
    await rm(join(FIXTURE, rel), { recursive: true, force: true });
  }
}

/** Size of a build: all files, and the JavaScript on its own as it would be served (gzip). */
async function dirSizes(dir: string): Promise<{ bytes: number; jsGzipBytes: number }> {
  let bytes = 0;
  let jsGzipBytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    bytes += statSync(path).size;
    if (path.endsWith(".js")) jsGzipBytes += gzipSync(await readFile(path)).length;
  }
  return { bytes, jsGzipBytes };
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 10) / 10;
  return { medianMs: round(sorted[Math.floor(sorted.length / 2)]!), minMs: round(sorted[0]!), maxMs: round(sorted.at(-1)!) };
}

const gen = Bun.spawnSync([process.execPath, join(FIXTURE, "generate.ts")], { cwd: FIXTURE });
if (gen.exitCode !== 0) throw new Error(gen.stderr.toString());

interface Case {
  name: string;
  cmd: string[];
  outDir: string;
  /** Extra keys for extkit.config.jsonc during this case (the original file is put back afterwards). */
  config?: Record<string, unknown>;
}
const cases: Case[] = [
  ...(nodePath ? [{ name: "wxt on node", cmd: [nodePath, WXT_JS, "build"], outDir: "dist-wxt/chrome-mv3" }] : []),
  { name: "wxt on bun", cmd: [process.execPath, "--bun", WXT_JS, "build"], outDir: "dist-wxt/chrome-mv3" },
  { name: "extkit", cmd: [process.execPath, EXTKIT_CLI, "build", FIXTURE], outDir: "dist-extkit/chrome-mv3" },
  // A second minify pass with Oxc, which Vite 8 (WXT) also uses: slower, smaller (see bench/BENCHMARK.md).
  { name: "extkit (minifier: oxc)", cmd: [process.execPath, EXTKIT_CLI, "build", FIXTURE], outDir: "dist-extkit/chrome-mv3", config: { minifier: "oxc" } },
];
const CONFIG = join(FIXTURE, "extkit.config.jsonc");
const originalConfig = await readFile(CONFIG, "utf8");

const results: Record<string, { times: number[]; bytes: number; jsGzipBytes: number }> = {};
try {
  for (const c of cases) {
    results[c.name] = { times: [], bytes: 0, jsGzipBytes: 0 };
    await writeFile(CONFIG, c.config ? JSON.stringify({ ...JSON.parse(originalConfig), ...c.config }, null, 2) : originalConfig);
    for (let i = 0; i < WARMUP + ITERATIONS; i++) {
      await clearCaches();
      const t0 = performance.now();
      const proc = Bun.spawnSync(c.cmd, { cwd: FIXTURE, env: process.env });
      const ms = performance.now() - t0;
      if (proc.exitCode !== 0) throw new Error(`${c.name} failed: ${proc.stderr.toString() || proc.stdout.toString()}`);
      if (i >= WARMUP) results[c.name]!.times.push(ms);
    }
    Object.assign(results[c.name]!, await dirSizes(join(FIXTURE, c.outDir)));
  }
} finally {
  await writeFile(CONFIG, originalConfig); // the fixture's config is never left changed
}

const extkitMedian = stats(results["extkit"]!.times).medianMs;
console.log(
  JSON.stringify(
    {
      fixture: "bench/fixture-heavy (popup + options + content + background; 150 components, recharts, react-router, react-query)",
      warmup: WARMUP,
      iterations: ITERATIONS,
      extkitRunner: EXTKIT_CLI === DIST_CLI ? "dist/cli.js" : "src/cli.ts",
      environment: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, bunVersion: Bun.version, nodeVersion: process.version },
      builds: Object.fromEntries(
        Object.entries(results).map(([name, r]) => {
          const s = stats(r.times);
          return [name, { ...s, outputKb: Math.round(r.bytes / 1024), jsGzipKb: Math.round(r.jsGzipBytes / 1024), vsExtkit: `${(s.medianMs / extkitMedian).toFixed(2)}x` }];
        }),
      ),
    },
    null,
    2,
  ),
);
await clearCaches();
