/**
 * Runs the test suite with coverage and enforces a project-wide floor.
 *
 * Bun's built-in `coverageThreshold` applies per file, which would fail on any single
 * under-tested file. This script enforces a global floor on total line and function coverage.
 * Ratchet the floors up as coverage improves; never lower them.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

// Set about one point under the lowest platform in CI. Windows measured 1.07 points under macOS on 2026-12-24 (81.45% against
// 82.53% lines, 80.02% against 80.12% functions); macOS now measures 84.13% lines and 80.64% functions.
const FLOORS = { lines: 0.82, functions: 0.79 };

/**
 * Per-file line floors for the code that ships to stores (`publish`), moves people's projects (`migrate`) and sits on a
 * trust boundary (see docs/THREAT_MODEL.md): these must stay well covered even when the global number is high. Set a
 * little under what each file has now, with more room for files whose tests partly skip on Windows.
 */
const FILE_FLOORS: Record<string, number> = {
  "src/publish/index.ts": 0.97,
  "src/migrate/wxt-migrate.ts": 0.85,
  "src/migrate/extensionjs-migrate.ts": 0.93,
  "src/migrate/boilerplate-migrate.ts": 0.97,
  "src/migrate/parcel-migrate.ts": 0.95,
  "src/migrate/rollup-ext-migrate.ts": 0.95,
  "src/migrate/toolbox-migrate.ts": 0.93,
  "src/migrate/migrate-package.ts": 0.9,
  "src/migrate/migrate-assets.ts": 0.95,
  // Trust boundaries: the dev control bridge, zip contents, browser archive extraction, config evaluation, the MCP server.
  "src/dev/control-bridge.ts": 0.84,
  "src/publish/pack.ts": 0.9,
  "src/browsers/install.ts": 0.92,
  "src/util/eval-bundle.ts": 0.8,
  "src/mcp/server.ts": 0.85,
  "src/quality/permission-usage.ts": 0.96,
  "src/build/out-dir.ts": 0.7,
  // Parsing every flag and refusing bad values is covered line by line; the framework adapters are covered through stand-in compilers.
  "src/cli/flags.ts": 0.97,
  // The framework plugins (one file each). Together they measure 0.73; the old single file's floor was 0.66. The Tailwind
  // file is low because most of it runs only with Tailwind installed, which this repo does not have.
  "src/frameworks/vue.ts": 0.95,
  "src/frameworks/svelte.ts": 0.95,
  "src/frameworks/solid.ts": 0.95,
  "src/frameworks/unocss.ts": 0.95,
  "src/frameworks/auto.ts": 0.95,
  "src/frameworks/packed-locales.ts": 0.9,
  "src/frameworks/shared.ts": 0.6,
  "src/frameworks/tailwind.ts": 0.38,
};
const root = join(import.meta.dir, "..");
const lcovDir = join(root, "coverage");

const proc = Bun.spawn(
  ["bun", "test", "--timeout", "30000", "--coverage", "--coverage-reporter=lcov", "--coverage-dir", lcovDir],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
);
const code = await proc.exited;
if (code !== 0) {
  console.error("\nTests failed; coverage floor not evaluated.");
  process.exit(code);
}

const lcovPath = join(lcovDir, "lcov.info");
if (!existsSync(lcovPath)) {
  console.error(`Coverage report not found at ${lcovPath}`);
  process.exit(1);
}

// Only the library's own sources count: tests build throwaway projects and bundles whose
// files also show up in the report.
const totals = { LF: 0, LH: 0, FNF: 0, FNH: 0 };
const perFile = new Map<string, { LF: number; LH: number }>();
let inSrc = false;
let current = "";
for (const line of (await Bun.file(lcovPath).text()).split("\n")) {
  const idx = line.indexOf(":");
  const key = idx === -1 ? line : line.slice(0, idx);
  const value = idx === -1 ? "" : line.slice(idx + 1);
  if (key === "SF") {
    // Normalize Windows separators so `src\foo.ts` and `C:\repo\src\foo.ts` match too.
    const file = value.replaceAll("\\", "/");
    const srcRoot = join(root, "src").replaceAll("\\", "/") + "/";
    inSrc = file.startsWith("src/") || file.startsWith(srcRoot);
    current = file.startsWith(srcRoot) ? file.slice(srcRoot.length - 4) : file;
    if (inSrc) perFile.set(current, { LF: 0, LH: 0 });
  }
  else if (inSrc && key in totals) {
    totals[key as keyof typeof totals] += Number(value);
    if (key === "LF" || key === "LH") perFile.get(current)![key] += Number(value);
  }
}
const lines = totals.LF ? totals.LH / totals.LF : 0;
const functions = totals.FNF ? totals.FNH / totals.FNF : 0;
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

console.log(`\nCoverage: lines ${pct(lines)} (floor ${pct(FLOORS.lines)}), functions ${pct(functions)} (floor ${pct(FLOORS.functions)})`);
const failed: string[] = [];
if (lines < FLOORS.lines) failed.push(`lines ${pct(lines)} < ${pct(FLOORS.lines)}`);
if (functions < FLOORS.functions) failed.push(`functions ${pct(functions)} < ${pct(FLOORS.functions)}`);
for (const [file, floor] of Object.entries(FILE_FLOORS)) {
  const f = perFile.get(file);
  if (!f) {
    failed.push(`${file} is missing from the coverage report`);
    continue;
  }
  const got = f.LF ? f.LH / f.LF : 0;
  if (got < floor) failed.push(`${file} lines ${pct(got)} < ${pct(floor)}`);
}
if (failed.length) {
  console.error(`Coverage floor not met: ${failed.join("; ")}`);
  process.exit(1);
}
