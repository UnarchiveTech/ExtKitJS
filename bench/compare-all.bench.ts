import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  EXTKIT_CLI,
  EXTJS_CACHE,
  FIXTURE,
  ITERATIONS,
  PLASMO_BIN,
  PLASMO_FIXTURE,
  WXT_BIN,
  extkitOutDir,
  cleanExtkitOutput,
  installRequested,
  installedVersion,
  printTable,
  saveResults,
  summarize,
  runExtkit,
  runExtensionJs,
  runPlasmo,
  runWxt,
  type FrameworkBench,
} from "./runners";

/**
 * One command, four frameworks: WXT, Extension.js, Plasmo and `extkit`.
 *
 * Each framework builds its own fixture with the same measurement rules
 * (`bench/runners.ts`): cold outputs deleted first, `ITERATIONS` cold samples,
 * one warm pass, and package/zip where the tool has a packaging step. `extkit`
 * is measured twice - on the WXT fixture and on the untouched Plasmo fixture , 
 * because those are two different projects, not two settings of one.
 *
 *   bun run build:cli && bun run bench:all
 *   BENCH_ITERATIONS=5 bun run bench:all
 *   bun run bench:all --install      # also installs Extension.js' fixture
 */

const order = ["WXT", "Extension.js", "Plasmo", "extkit (WXT fixture)", "extkit (Plasmo fixture)"];

const startDirs = [
  join(FIXTURE, "dist-wxt"),
  join(PLASMO_FIXTURE, "dist"),
  join(PLASMO_FIXTURE, "build"),
  join(PLASMO_FIXTURE, ".plasmo"),
  join(EXTJS_CACHE, "dist"),
];
for (const dir of startDirs) rmSync(dir, { recursive: true, force: true });
await cleanExtkitOutput(FIXTURE);
await cleanExtkitOutput(PLASMO_FIXTURE);

const results: FrameworkBench[] = [];

if (existsSync(WXT_BIN) || existsSync(`${WXT_BIN}.exe`)) {
  results.push(await runWxt());
} else {
  console.log("[compare-all] WXT not installed in bench/fixture, skipping.");
}

const extjs = await runExtensionJs();
if (extjs) {
  results.push(extjs);
} else {
  console.log("[compare-all] Extension.js not cached, skipping (pass --install to add it).");
}

if (existsSync(PLASMO_BIN)) {
  results.push(await runPlasmo());
} else {
  console.log("[compare-all] Plasmo not installed in bench/fixture-plasmo, skipping.");
}

results.push(await runExtkit(FIXTURE, { framework: "extkit (WXT fixture)" }));
console.log(`[compare-all] extkit (WXT fixture) outDir: ${extkitOutDir(FIXTURE)}`);
results.push(await runExtkit(PLASMO_FIXTURE, { framework: "extkit (Plasmo fixture)" }));

const versions = {
  wxt: installedVersion(join(FIXTURE, "node_modules", "wxt", "package.json")),
  plasmo: installedVersion(join(PLASMO_FIXTURE, "node_modules", "plasmo", "package.json")),
  "extension.js": installedVersion(join(EXTJS_CACHE, "node_modules", "extension", "package.json")),
};
if (installRequested) rmSync(EXTJS_CACHE, { recursive: true, force: true });

results.sort((a, b) => order.indexOf(a.framework) - order.indexOf(b.framework));

printTable(results);

const payload = { bunVersion: Bun.version, iterations: ITERATIONS, cli: EXTKIT_CLI, versions, results: summarize(results) };
console.log(JSON.stringify(payload, null, 2));
await saveResults("compare-all", payload);
