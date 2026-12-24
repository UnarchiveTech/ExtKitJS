import { existsSync, readdirSync, statSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { migrateToolboxProject } from "../src/migrate/toolbox-migrate";
import {
  BENCH_ROOT,
  EXTKIT_CLI,
  ITERATIONS,
  countPackages,
  installRequested,
  installedVersion,
  printTable,
  saveResults,
  summarize,
  timeCmd,
  type FrameworkBench,
  type Sampled,
} from "./runners";

/**
 * webextension-toolbox (webpack) vs `extkit` on the same project.
 *
 *   bun run bench:toolbox --install   # installs the toolbox in bench/fixture-toolbox
 *   bun run bench:toolbox
 *
 * Differences from the other benchmarks, all on purpose:
 * - `webextension-toolbox build` always writes a zip too, so it is compared with `extkit pack` (build plus zip).
 * - Webpack is pinned to 5.105.4 in the fixture. Toolbox 7.1.1 does not run with webpack 5.114.2, the latest on
 *   2026-12-24: its progress bar (`webpackbar`) passes options that webpack now rejects.
 * - Every sample starts with the outputs and caches removed, for both tools.
 * - A first, unmeasured run of each tool warms the OS file cache.
 */
const FIXTURE = join(BENCH_ROOT, "fixture-toolbox");
const COPY = join(BENCH_ROOT, ".tmp-toolbox-extkit");
const TOOLBOX = join(FIXTURE, "node_modules", ".bin", "webextension-toolbox");

if (installRequested && !existsSync(TOOLBOX)) {
  const install = Bun.spawnSync(["bun", "install"], { cwd: FIXTURE, stdout: "inherit", stderr: "inherit" });
  if (install.exitCode !== 0) throw new Error("Failed to install bench/fixture-toolbox");
}
if (!existsSync(TOOLBOX)) {
  console.log("Run `bun run bench:toolbox --install` first.");
  process.exit(1);
}

const cleanToolbox = () =>
  Promise.all(["dist", "packages", "node_modules/.cache"].map((d) => rm(join(FIXTURE, d), { recursive: true, force: true })));
const cleanExtkit = () =>
  Promise.all([".extension", ".extkit", "dist", "packages"].map((d) => rm(join(COPY, d), { recursive: true, force: true })));

await rm(COPY, { recursive: true, force: true });
await cp(FIXTURE, COPY, { recursive: true, filter: (src) => !src.includes("node_modules") });
await migrateToolboxProject(COPY, { dryRun: false });

async function cold(label: string, clean: () => Promise<unknown>, cmd: string[], cwd: string): Promise<Sampled[]> {
  const samples: Sampled[] = [];
  for (let i = 0; i <= ITERATIONS; i++) {
    await clean();
    const s = await timeCmd(cmd, cwd);
    if (i > 0) samples.push(s); // sample 0 only warms the OS file cache
  }
  console.log(`${label}: ${samples.map((s) => Math.round(s.wallMs)).join(" ")} ms`);
  return samples;
}

const zipBytes = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".zip")).map((f) => statSync(join(dir, f)).size)[0] : undefined;

const node = ["node", TOOLBOX, "build", "chrome"];
const rows: FrameworkBench[] = [];

const tbCold = await cold("toolbox (default)", cleanToolbox, node, FIXTURE);
rows.push({
  framework: "webextension-toolbox",
  fixture: "fixture-toolbox",
  cold: tbCold,
  zipBytes: zipBytes(join(FIXTURE, "packages")),
  packages: countPackages(FIXTURE),
});

const tbNoMaps = await cold("toolbox (-d false)", cleanToolbox, [...node, "-d", "false"], FIXTURE);
rows.push({
  framework: "webextension-toolbox, no source maps",
  fixture: "fixture-toolbox",
  cold: tbNoMaps,
  zipBytes: zipBytes(join(FIXTURE, "packages")),
  packages: countPackages(FIXTURE),
});

const ekBuild = await cold("extkit build", cleanExtkit, ["bun", "run", EXTKIT_CLI, "build", COPY], COPY);
rows.push({ framework: "extkit build", fixture: "migrated copy", cold: ekBuild, packages: countPackages(COPY) });

const ekPack = await cold("extkit pack", cleanExtkit, ["bun", "run", EXTKIT_CLI, "pack", COPY], COPY);
rows.push({
  framework: "extkit pack (build + zip)",
  fixture: "migrated copy",
  cold: ekPack,
  zipBytes: zipBytes(join(COPY, ".extension")) ?? zipBytes(COPY),
  packages: countPackages(COPY), // the copy has no node_modules: extkit needs nothing from the old tool
});

printTable(rows);
await saveResults("toolbox", {
  bunVersion: Bun.version,
  iterations: ITERATIONS,
  versions: {
    "webextension-toolbox": installedVersion(join(FIXTURE, "node_modules", "@webextension-toolbox", "webextension-toolbox", "package.json")),
    webpack: installedVersion(join(FIXTURE, "node_modules", "webpack", "package.json")),
  },
  results: summarize(rows),
});
const best = (s: Sampled[]) => Math.min(...s.map((x) => x.wallMs));
console.log(`\nBest sample: extkit pack is ${(best(tbCold) / best(ekPack)).toFixed(1)}x faster than toolbox (${(best(tbNoMaps) / best(ekPack)).toFixed(1)}x with source maps off).`);
await rm(COPY, { recursive: true, force: true });
