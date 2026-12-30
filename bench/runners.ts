import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";

/**
 * Shared measurement code for `bench/compare-all.bench.ts` and
 * `bench/plasmo-vs-extkit.bench.ts`.
 *
 * Every framework is measured the same way, so the numbers can be put in one
 * table: one cold sample per iteration (outputs and framework cache removed
 * first), plus one extra pass over the outputs just written as "warm". Wall time
 * is subprocess time and includes CLI startup; internal time is the tool's own
 * `Finished in …` / `complete in …` line when it prints one.
 */

export const BENCH_ROOT = import.meta.dir;
export const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 3);

export const FIXTURE = join(BENCH_ROOT, "fixture");
export const PLASMO_FIXTURE = join(BENCH_ROOT, "fixture-plasmo");
export const EXTJS_CACHE = join(BENCH_ROOT, ".tmp-extjs-compare");
export const WXT_BIN = join(FIXTURE, "node_modules", ".bin", "wxt");
export const PLASMO_BIN = join(PLASMO_FIXTURE, "node_modules", "plasmo", "bin", "index.mjs");
export const EXTKIT_CLI = existsSync(join(BENCH_ROOT, "..", "dist", "cli.js"))
  ? join(BENCH_ROOT, "..", "dist", "cli.js")
  : join(BENCH_ROOT, "..", "src", "cli.ts");

export const installRequested = Bun.argv.includes("--install");

const INTERNAL_TIME = /(?:Finished in|complete in)\s*([\d.]+)\s*ms/i;

export interface Sampled {
  wallMs: number;
  internalMs?: number | undefined;
}

export interface FrameworkBench {
  framework: string;
  fixture: string;
  /** One sample per iteration; `cold[0]` starts with no outputs on disk. */
  cold: Sampled[];
  /** One pass over the outputs written by the last cold iteration. */
  warm?: Sampled;
  /** Package/zip timings, when the framework packages separately. */
  pack?: Sampled[];
  zipBytes?: number | undefined;
  packages: number;
}

export async function timeCmd(cmd: string[], cwd: string): Promise<Sampled> {
  const started = performance.now();
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const wallMs = Math.round((performance.now() - started) * 100) / 100;
  const output = `${stdout}\n${stderr}`;
  if (code !== 0) {
    throw new Error(`Command failed (${cmd.join(" ")}):\n${output}`);
  }
  const match = INTERNAL_TIME.exec(output);
  return { wallMs, internalMs: match ? Number(match[1]) : undefined };
}

export const avg = (values: number[]) =>
  Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100;
export const min = (values: number[]) => Math.min(...values);
export const max = (values: number[]) => Math.max(...values);

export function findZipSize(dir: string): number | undefined {
  if (!existsSync(dir)) return undefined;
  for (const name of new Bun.Glob("**/*.zip").scanSync({ cwd: dir })) {
    return statSync(join(dir, name)).size;
  }
  return undefined;
}

export function fileSize(path: string): number | undefined {
  return existsSync(path) ? statSync(path).size : undefined;
}

export function countPackages(dir: string): number {
  const modules = join(dir, "node_modules");
  if (!existsSync(modules)) return 0;
  let count = 0;
  for (const name of readdirSync(modules)) {
    if (name.startsWith(".")) continue;
    count += name.startsWith("@") ? readdirSync(join(modules, name)).length : 1;
  }
  return count;
}

const EXTKIT_CONFIG_NAMES = [
  "extkit.config.jsonc",
  "extkit.config.json",
  "extkit.config.ts",
  "extkit.config.jsonc",
  "extkit.config.ts",
] as const;

/** Where `extkit` writes for this fixture: its config's `outDir`, else `dist`. */
export function extkitOutDir(fixture: string): string {
  for (const name of EXTKIT_CONFIG_NAMES) {
    const path = join(fixture, name);
    if (!existsSync(path)) continue;
    const match = /["']?outDir["']?\s*:\s*["'`]([^"'`]+)["'`]/.exec(readFileSync(path, "utf8"));
    if (match) return join(fixture, match[1]!);
  }
  return join(fixture, "dist");
}

/** `extkit pack` writes `<outDir>.zip`; fall back to any zip below it. */
export const zipSize = (outDir: string) =>
  existsSync(`${outDir}.zip`) ? statSync(`${outDir}.zip`).size : findZipSize(outDir);

/** Remove a extkit output dir and the zip `pack` produced from it. */
export async function cleanExtkitOutput(fixture: string): Promise<void> {
  const outDir = extkitOutDir(fixture);
  await Promise.all([
    rm(outDir, { recursive: true, force: true }),
    rm(`${outDir}.zip`, { force: true }),
  ]);
}

/** `extkit` on any fixture, measured in the output dir that fixture configures. */
export async function runExtkit(
  fixture: string,
  options: { framework?: string } = {},
): Promise<FrameworkBench> {
  const outDir = extkitOutDir(fixture);
  const build = ["bun", "run", EXTKIT_CLI, "build", fixture];
  const cold: Sampled[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    if (i === 0) await cleanExtkitOutput(fixture);
    cold.push(await timeCmd(build, fixture));
  }
  const warm = await timeCmd(build, fixture);
  const pack = [await timeCmd(["bun", "run", EXTKIT_CLI, "pack", fixture], fixture)];
  return {
    framework: options.framework ?? "extkitjs",
    fixture: relative(BENCH_ROOT, fixture),
    cold,
    warm,
    pack,
    zipBytes: zipSize(outDir),
    packages: countPackages(fixture),
  };
}

/** WXT on `fixture` (built into `dist-wxt` by that fixture's `wxt.config.ts`). */
export async function runWxt(fixture = FIXTURE): Promise<FrameworkBench> {
  const bin = existsSync(`${WXT_BIN}.exe`) ? `${WXT_BIN}.exe` : WXT_BIN;
  const outDir = join(fixture, "dist-wxt");
  const cold: Sampled[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    if (i === 0) await rm(outDir, { recursive: true, force: true });
    cold.push(await timeCmd([bin, "build"], fixture));
  }
  const warm = await timeCmd([bin, "build"], fixture);
  const pack = [await timeCmd([bin, "zip"], fixture)];
  return {
    framework: "WXT",
    fixture: relative(BENCH_ROOT, fixture),
    cold,
    warm,
    pack,
    zipBytes: findZipSize(outDir),
    packages: countPackages(fixture),
  };
}

/** Real Plasmo (Parcel) on the untouched `fixture-plasmo` project. */
export async function runPlasmo(fixture = PLASMO_FIXTURE): Promise<FrameworkBench> {
  if (!existsSync(PLASMO_BIN)) {
    throw new Error(
      `Plasmo is not installed in ${fixture}.\nRun: cd bench/fixture-plasmo && bun install`,
    );
  }
  const buildDir = join(fixture, "build");
  const cacheDir = join(fixture, ".plasmo");
  const outDir = join(fixture, "dist");
  const clean = () =>
    Promise.all([
      rm(cacheDir, { recursive: true, force: true }),
      rm(buildDir, { recursive: true, force: true }),
      rm(outDir, { recursive: true, force: true }),
    ]);

  const cold: Sampled[] = [];
  const pack: Sampled[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    await clean();
    cold.push(await timeCmd(["node", PLASMO_BIN, "build"], fixture));
    pack.push(await timeCmd(["node", PLASMO_BIN, "package"], fixture));
  }
  const warm = await timeCmd(["node", PLASMO_BIN, "build"], fixture);
  return {
    framework: "Plasmo",
    fixture: relative(BENCH_ROOT, fixture),
    cold,
    warm,
    pack,
    zipBytes: fileSize(join(buildDir, "chrome-mv3-prod.zip")),
    packages: countPackages(fixture),
  };
}

/**
 * Extension.js needs a small MV3 project of its own; it is created in
 * `bench/.tmp-extjs-compare` and installed only with `--install`.
 */
async function prepareExtensionJsFixture(): Promise<void> {
  await mkdir(EXTJS_CACHE, { recursive: true });
  await Bun.write(
    join(EXTJS_CACHE, "package.json"),
    JSON.stringify({ name: "extjs-bench", private: true }),
  );
  await Bun.write(
    join(EXTJS_CACHE, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "ExtJS Bench",
      version: "1.0.0",
      background: { service_worker: "background.ts", type: "module" },
      action: { default_popup: "popup.html" },
      content_scripts: [{ matches: ["https://example.com/*"], js: ["content.ts"] }],
    }),
  );
  await Bun.write(join(EXTJS_CACHE, "background.ts"), `console.log("bg");\n`);
  await Bun.write(
    join(EXTJS_CACHE, "popup.html"),
    `<html><body><script type="module" src="./popup.ts"></script></body></html>`,
  );
  await Bun.write(join(EXTJS_CACHE, "popup.ts"), `console.log("popup");\n`);
  await Bun.write(join(EXTJS_CACHE, "content.ts"), `console.log("content");\n`);
  const install = Bun.spawnSync(["bun", "add", "-D", "extension"], {
    cwd: EXTJS_CACHE,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (install.exitCode !== 0) {
    throw new Error("Failed to install `extension` for the Extension.js benchmark.");
  }
}

/** Extension.js, or `undefined` when it is neither cached nor `--install`ed. */
export async function runExtensionJs(): Promise<FrameworkBench | undefined> {
  if (!existsSync(join(EXTJS_CACHE, "node_modules"))) {
    if (!installRequested) return undefined;
    await prepareExtensionJsFixture();
  }
  const extBin = join(EXTJS_CACHE, "node_modules", ".bin", "extension");
  if (!existsSync(extBin) && !existsSync(`${extBin}.exe`)) return undefined;
  const bin = existsSync(`${extBin}.exe`) ? `${extBin}.exe` : extBin;
  const outDir = join(EXTJS_CACHE, "dist");
  const cold: Sampled[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    if (i === 0) await rm(outDir, { recursive: true, force: true });
    cold.push(await timeCmd([bin, "build"], EXTJS_CACHE));
  }
  const warm = await timeCmd([bin, "build"], EXTJS_CACHE);
  return {
    framework: "Extension.js",
    fixture: relative(BENCH_ROOT, EXTJS_CACHE),
    cold,
    warm,
    zipBytes: findZipSize(outDir),
    packages: countPackages(EXTJS_CACHE),
  };
}

export interface BenchSummaryRow {
  framework: string;
  fixture: string;
  coldMs: { samples: number[]; avg: number; min: number; max: number; median: number };
  warmMs?: number | undefined;
  packMs?: number[] | undefined;
  zipBytes?: number | undefined;
  packages: number;
}

const medianOf = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** The numbers worth keeping from a run (no per-sample internals), as written to the results file. */
export function summarize(rows: FrameworkBench[]): BenchSummaryRow[] {
  return rows.map((row) => {
    const samples = row.cold.map((s) => s.wallMs);
    return {
      framework: row.framework,
      fixture: row.fixture,
      coldMs: { samples, avg: avg(samples), min: min(samples), max: max(samples), median: medianOf(samples) },
      warmMs: row.warm?.wallMs,
      packMs: row.pack?.map((s) => s.wallMs),
      zipBytes: row.zipBytes,
      packages: row.packages,
    };
  });
}

/** Version of an installed package, or undefined when it is not installed. */
export function installedVersion(packageJsonPath: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(packageJsonPath, "utf8")) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/**
 * Writes `<BENCH_RESULTS_DIR>/<name>.json` when the directory is set (CI sets it). Nothing is written otherwise, so a
 * local run does not leave files behind.
 */
export async function saveResults(name: string, payload: unknown): Promise<void> {
  const dir = process.env.BENCH_RESULTS_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, `${name}.json`), JSON.stringify(payload, null, 2) + "\n");
}

const pad = (text: string, width: number) => text.padEnd(width);

const fmtMs = (value: number | undefined) =>
  value === undefined ? ", " : `${value.toLocaleString("en-US")} ms`;

const fmtCold = (row: FrameworkBench) =>
  `${fmtMs(min(row.cold.map((s) => s.wallMs)))}-${fmtMs(max(row.cold.map((s) => s.wallMs)))}`;

export function printTable(rows: FrameworkBench[]): void {
  const header = ["Framework", "Fixture", "Cold build", "Warm build", "Package", "Zip", "Packages"];
  const body = rows.map((row) => [
    row.framework,
    row.fixture,
    fmtCold(row),
    fmtMs(row.warm?.wallMs),
    row.pack ? fmtMs(avg(row.pack.map((s) => s.wallMs))) : ", ",
    row.zipBytes === undefined ? ", " : `${row.zipBytes.toLocaleString("en-US")} B`,
    String(row.packages),
  ]);
  const widths = header.map((_, column) =>
    Math.max(...[header, ...body].map((line) => line[column]!.length)),
  );
  const line = (cells: string[]) =>
    cells.map((cell, column) => pad(cell, widths[column]!)).join("  ").trimEnd();
  console.log("");
  console.log(line(header));
  console.log(widths.map((width) => "-".repeat(width)).join("  "));
  for (const cells of body) console.log(line(cells));
  console.log("");
}
