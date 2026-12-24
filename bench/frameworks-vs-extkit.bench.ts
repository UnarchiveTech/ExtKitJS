import { existsSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { migrateCrxjsProject, migrateExtensionJsProject } from "../src/migrate/extensionjs-migrate";
import {
  BENCH_ROOT,
  ITERATIONS,
  countPackages,
  installRequested,
  installedVersion,
  printTable,
  runExtkit,
  saveResults,
  summarize,
  timeCmd,
  type FrameworkBench,
  type Sampled,
} from "./runners";

/**
 * Benchmarks CRXJS, vite-plugin-web-extension, Bedframe, and ExtKit side-by-side.
 * Installs all temporary benchmark dependencies into `wxt-v2/.tmp-bench-*` (outside `extkit/`).
 *
 *   bun run bench:frameworks
 *   bun run bench:frameworks --install
 */
const WORKSPACE_ROOT = resolve(BENCH_ROOT, "../..");

async function prepareTempCopy(fixtureName: string, targetDir: string) {
  const srcDir = join(BENCH_ROOT, fixtureName);
  if (!existsSync(targetDir)) {
    await cp(srcDir, targetDir, {
      recursive: true,
      filter: (src) => !src.includes("node_modules") && !src.includes("dist"),
    });
  }
  if (installRequested && !existsSync(join(targetDir, "node_modules"))) {
    console.log(`Installing ${fixtureName} into ${targetDir}...`);
    const res = Bun.spawnSync(["bun", "install"], {
      cwd: targetDir,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (res.exitCode !== 0) {
      throw new Error(`Failed to install ${fixtureName} in ${targetDir}`);
    }
  }
}

async function benchExternal(
  label: string,
  fixtureName: string,
  tempDir: string,
  binRel: string,
  buildArgs: string[],
  outSubdir = "dist",
): Promise<FrameworkBench | undefined> {
  await prepareTempCopy(fixtureName, tempDir);
  const rawBin = join(tempDir, "node_modules", ".bin", binRel);
  const bin = existsSync(`${rawBin}.exe`) ? `${rawBin}.exe` : rawBin;
  if (!existsSync(bin)) {
    console.log(`Skipping ${label} (run with --install or install inside ${tempDir}).`);
    return undefined;
  }
  const cold: Sampled[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    await rm(join(tempDir, outSubdir), { recursive: true, force: true });
    await rm(join(tempDir, "node_modules", ".vite"), { recursive: true, force: true });
    cold.push(await timeCmd([bin, ...buildArgs], tempDir));
  }
  const warm = await timeCmd([bin, ...buildArgs], tempDir);
  return {
    framework: label,
    fixture: fixtureName,
    cold,
    warm,
    packages: countPackages(tempDir),
  };
}

const rows: FrameworkBench[] = [];

const crxRow = await benchExternal(
  "CRXJS (Vite)",
  "fixture-crxjs",
  join(WORKSPACE_ROOT, ".tmp-bench-crxjs"),
  "vite",
  ["build"],
);
if (crxRow) rows.push(crxRow);

const viteWebExtRow = await benchExternal(
  "vite-plugin-web-extension",
  "fixture-vite-webext",
  join(WORKSPACE_ROOT, ".tmp-bench-vite-webext"),
  "vite",
  ["build"],
);
if (viteWebExtRow) rows.push(viteWebExtRow);

const bedframeRow = await benchExternal(
  "Bedframe",
  "fixture-bedframe",
  join(WORKSPACE_ROOT, ".tmp-bench-bedframe"),
  "bedframe",
  ["build"],
);
if (bedframeRow) rows.push(bedframeRow);

// ExtKit (migrated from fixture-vite-webext in temp dir outside extkit/)
const extkitDir = join(WORKSPACE_ROOT, ".tmp-bench-extkit-webext");
await rm(extkitDir, { recursive: true, force: true });
await cp(join(BENCH_ROOT, "fixture-vite-webext"), extkitDir, {
  recursive: true,
  filter: (src) => !src.includes("node_modules") && !src.includes("dist"),
});
await migrateExtensionJsProject(extkitDir, { dryRun: false });
rows.push(await runExtkit(extkitDir, { framework: "ExtKit (webext)" }));

const extkitCrxDir = join(WORKSPACE_ROOT, ".tmp-bench-extkit-crxjs");
await rm(extkitCrxDir, { recursive: true, force: true });
await cp(join(BENCH_ROOT, "fixture-crxjs"), extkitCrxDir, {
  recursive: true,
  filter: (src) => !src.includes("node_modules") && !src.includes("dist"),
});
await migrateCrxjsProject(extkitCrxDir, { dryRun: false });
rows.push(await runExtkit(extkitCrxDir, { framework: "ExtKit (crxjs)" }));

printTable(rows);

await saveResults("frameworks", {
  bunVersion: Bun.version,
  iterations: ITERATIONS,
  versions: {
    crxjs: installedVersion(join(WORKSPACE_ROOT, ".tmp-bench-crxjs", "node_modules", "@crxjs", "vite-plugin", "package.json")),
    "vite-plugin-web-extension": installedVersion(join(WORKSPACE_ROOT, ".tmp-bench-vite-webext", "node_modules", "vite-plugin-web-extension", "package.json")),
    bedframe: installedVersion(join(WORKSPACE_ROOT, ".tmp-bench-bedframe", "node_modules", "@bedframe", "core", "package.json")),
  },
  results: summarize(rows),
});
