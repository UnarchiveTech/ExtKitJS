import { existsSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { migrateCrxjsProject } from "../src/migrate/extensionjs-migrate";
import {
  BENCH_ROOT,
  ITERATIONS,
  countPackages,
  installRequested,
  printTable,
  runExtkit,
  timeCmd,
  type FrameworkBench,
  type Sampled,
} from "./runners";

/**
 * Benchmarks CRXJS (`vite build`) vs migrated `extkit build` on `bench/fixture-crxjs`.
 *
 *   bun run bench:crxjs
 *   bun run bench:crxjs --install   # installs vite + @crxjs/vite-plugin in fixture-crxjs
 */
const CRXJS_FIXTURE = join(BENCH_ROOT, "fixture-crxjs");
const CRXJS_MIGRATED = join(BENCH_ROOT, ".tmp-crxjs-extkit");
const VITE_BIN = join(CRXJS_FIXTURE, "node_modules", ".bin", "vite");
const viteExe = existsSync(`${VITE_BIN}.exe`) ? `${VITE_BIN}.exe` : VITE_BIN;

if (installRequested && !existsSync(viteExe)) {
  console.log("Installing Vite + @crxjs/vite-plugin in bench/fixture-crxjs...");
  const install = Bun.spawnSync(["bun", "install"], {
    cwd: CRXJS_FIXTURE,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (install.exitCode !== 0) {
    console.error("Failed to install fixture-crxjs dependencies.");
    process.exit(1);
  }
}

const rows: FrameworkBench[] = [];

if (existsSync(viteExe)) {
  const cold: Sampled[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    await rm(join(CRXJS_FIXTURE, "dist"), { recursive: true, force: true });
    await rm(join(CRXJS_FIXTURE, "node_modules", ".vite"), { recursive: true, force: true });
    cold.push(await timeCmd([viteExe, "build"], CRXJS_FIXTURE));
  }
  const warm = await timeCmd([viteExe, "build"], CRXJS_FIXTURE);
  rows.push({
    framework: "CRXJS (Vite)",
    fixture: "fixture-crxjs",
    cold,
    warm,
    packages: countPackages(CRXJS_FIXTURE),
  });
} else {
  console.log("Skipping CRXJS Vite side (run `bun run bench:crxjs --install` to install vite + @crxjs/vite-plugin).");
}

await rm(CRXJS_MIGRATED, { recursive: true, force: true });
await cp(CRXJS_FIXTURE, CRXJS_MIGRATED, {
  recursive: true,
  filter: (src) => !src.includes("node_modules") && !src.includes(join(CRXJS_FIXTURE, "dist")),
});
await migrateCrxjsProject(CRXJS_MIGRATED, { dryRun: false });
rows.push(await runExtkit(CRXJS_MIGRATED, { framework: "extkit (migrated)" }));

printTable(rows);
await rm(CRXJS_MIGRATED, { recursive: true, force: true });
