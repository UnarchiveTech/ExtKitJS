import { existsSync, readFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildExtension } from "../src/build";
import { loadConfig } from "../src/config";
import { migrateCrxjsProject, migrateExtensionJsProject, migrateViteWebExtProject } from "../src/migrate/extensionjs-migrate";
import { migratePlasmoProject } from "../src/compat/plasmo";
import { migrateWxtProject } from "../src/migrate/wxt-migrate";
import { dirStats, diffManifests, median, type DirStats, type ManifestDiff } from "./case-study-lib";
import { BENCH_ROOT, EXTKIT_CLI, timeCmd } from "./runners";

/**
 * Migration case studies: real starter projects (the ones in `test/fixtures/migrations`, from each tool's own repo)
 * are built with their original tool, migrated with `extkit migrate`, and built again with extkit.
 *
 *   bun run build:cli && bun run bench/case-study.ts [wxt/react crxjs/vue ...]
 *
 * Needs the network (`bun install` of each project's own dependencies). Writes `bench/case-studies.json`.
 * Timing is the bundler only (`wxt build` / `vite build` / `plasmo build` / `extension build`), not `tsc`, so the two sides do the same job; the
 * migrated project is built from the same `node_modules`. Wall time includes CLI start-up.
 */
const FIXTURES = join(BENCH_ROOT, "..", "test", "fixtures", "migrations");
const WORK = join(resolve(BENCH_ROOT, "../.."), ".tmp-case-studies");
const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 3);

type Kind = "wxt" | "crxjs" | "vite-web-extension" | "plasmo" | "extensionjs";
interface Case {
  id: string;
  kind: Kind;
  /** The original tool's bundler command, relative to the project's `node_modules/.bin`. */
  cmd: string[];
  /** Folders the original tool writes (removed before each cold build). */
  clean: string[];
  /** The original tool's output folder that holds `manifest.json`. */
  out: string;
}

const wxt = (name: string): Case => ({ id: `wxt/${name}`, kind: "wxt", cmd: ["wxt", "build"], clean: [".output", ".wxt", "node_modules/.vite"], out: ".output/chrome-mv3" });
const vite = (kind: Kind, name: string): Case => ({ id: `${kind}/${name}`, kind, cmd: ["vite", "build"], clean: ["dist", "node_modules/.vite"], out: "dist" });
const plasmo = (name: string): Case => ({ id: `plasmo/${name}`, kind: "plasmo", cmd: ["plasmo", "build"], clean: [".plasmo", "build", "node_modules/.cache"], out: "build/chrome-mv3-prod" });
const extjs = (name: string): Case => ({ id: `extensionjs/${name}`, kind: "extensionjs", cmd: ["extension", "build"], clean: ["dist"], out: "dist/chromium" });
/** Plasmo's own examples (PlasmoHQ/examples), vendored in test/fixtures/migrations/plasmo. */
export const PLASMO_EXAMPLES = [
  "with-popup", "with-content-scripts-ui", "with-tailwindcss", "with-vue", "with-svelte", "with-sidepanel", "with-options-ui",
  "with-storage", "with-messaging", "with-tabs", "with-newtab", "with-src", "with-env", "with-locales-i18n", "with-declarative-net-request",
  "with-devtools", "with-main-world", "with-many-content-scripts", "with-web-accessible-resources", "with-css-modules",
  "with-react-router", "with-redux", "with-jotai", "with-background",
];
const CASES: Case[] = [
  wxt("vanilla"), wxt("react"), wxt("vue"), wxt("svelte"), wxt("solid"),
  vite("crxjs", "vanilla"), vite("crxjs", "react"), vite("crxjs", "vue"), vite("crxjs", "svelte"), vite("crxjs", "solid"),
  vite("vite-web-extension", "vue-ts"),
  ...PLASMO_EXAMPLES.map(plasmo),
  ...["action", "action-react", "action-vue", "action-svelte", "content-react", "content-typescript", "newtab-react", "sidebar"].map(extjs),
];

export interface CaseResult {
  id: string;
  original?: { coldMs: number[]; stats: DirStats; error?: string };
  migration?: { actions: number; warnings: string[]; ms: number };
  extkit?: { coldMs: number[]; stats: DirStats; error?: string };
  manifest?: ManifestDiff;
  /** The same project built the way `extkit dev` builds it, then rebuilt after one saved file. */
  dev?: { ok: boolean; firstMs?: number; rebuildMs?: number; manifestStable?: boolean; error?: string };
}

const bin = (dir: string, name: string) => join(dir, "node_modules", ".bin", name);

async function copyProject(id: string, to: string) {
  await rm(to, { recursive: true, force: true });
  await cp(join(FIXTURES, id), to, { recursive: true, filter: (s) => !s.includes("node_modules") });
  // The CRXJS playgrounds depend on the plugin through their monorepo (`workspace:*`); use the published release.
  const pkgFile = join(to, "package.json");
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as Record<string, Record<string, string> | undefined>;
  for (const field of ["dependencies", "devDependencies"]) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (range.startsWith("workspace:")) pkg[field]![name] = "latest";
    }
  }
  // Extension.js's examples are meant to be used with `npx extension`; install its CLI so they can be built.
  if (id.startsWith("extensionjs/")) pkg["devDependencies"] = { ...pkg["devDependencies"], extension: "latest" };
  await Bun.write(pkgFile, JSON.stringify(pkg, null, 2) + "\n");
}

async function coldBuilds(dir: string, cmd: string[], clean: string[]): Promise<number[]> {
  const times: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    await Promise.all(clean.map((c) => rm(join(dir, c), { recursive: true, force: true })));
    times.push((await timeCmd(cmd, dir)).wallMs);
  }
  return times;
}

const readManifest = (dir: string) => JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;
const failure = (e: unknown) => (e instanceof Error ? e.message.split("\n").filter(Boolean).slice(-8).join("\n") : String(e));

async function runCase(c: Case): Promise<CaseResult> {
  const result: CaseResult = { id: c.id };
  const dir = join(WORK, c.id.replace("/", "-"));
  await copyProject(c.id, dir);
  console.log(`\n${c.id}: bun install`);
  const install = Bun.spawnSync(["bun", "install"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  if (install.exitCode !== 0) throw new Error(`bun install failed for ${c.id}:\n${install.stderr.toString()}`);

  // 1. The original tool.
  try {
    const coldMs = await coldBuilds(dir, [bin(dir, c.cmd[0]!), ...c.cmd.slice(1)], c.clean);
    result.original = { coldMs, stats: dirStats(join(dir, c.out)) };
  } catch (e) {
    result.original = { coldMs: [], stats: { files: 0, bytes: 0 }, error: failure(e) };
  }
  const originalManifest = existsSync(join(dir, c.out, "manifest.json")) ? readManifest(join(dir, c.out)) : undefined;

  // The original tool's output stays out of what extkit reads (its checks look at the project folder).
  await Promise.all(c.clean.filter((p) => !p.startsWith("node_modules")).map((p) => rm(join(dir, p), { recursive: true, force: true })));

  // 2. The migration, on a copy that keeps the installed dependencies.
  const started = performance.now();
  const migrate = {
    wxt: migrateWxtProject,
    crxjs: migrateCrxjsProject,
    "vite-web-extension": migrateViteWebExtProject,
    plasmo: migratePlasmoProject,
    extensionjs: migrateExtensionJsProject,
  }[c.kind];
  const res = await migrate(dir, { dryRun: false });
  result.migration = { actions: res.actions.length, warnings: res.warnings, ms: Math.round(performance.now() - started) };

  // 3. extkit. The migration may add packages (Solid's Babel preset); install those, but not `extkitjs` itself,
  // which the harness runs from this checkout.
  const pkgFile = join(dir, "package.json");
  const pkgJson = JSON.parse(readFileSync(pkgFile, "utf8")) as { devDependencies?: Record<string, string> };
  delete pkgJson.devDependencies?.["extkitjs"];
  await Bun.write(pkgFile, JSON.stringify(pkgJson, null, 2) + "\n");
  Bun.spawnSync(["bun", "install"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  try {
    const cfg = await loadConfig(dir);
    const build = ["bun", "run", EXTKIT_CLI, "build", dir];
    const coldMs = await coldBuilds(dir, build, [cfg.outDir.replace(dir + "/", "")]);
    result.extkit = { coldMs, stats: dirStats(cfg.outDir) };
    if (originalManifest) result.manifest = diffManifests(originalManifest, readManifest(cfg.outDir));
  } catch (e) {
    result.extkit = { coldMs: [], stats: { files: 0, bytes: 0 }, error: failure(e) };
  }

  // 4. `extkit dev`: its build differs from `extkit build` (stable chunk names, the reload client), and a project that
  // builds fine can still fail there. Build it that way, then save one file and rebuild from the cache.
  if (result.extkit && !result.extkit.error) {
    try {
      const sessionCache = {};
      const devOptions = { devReloadPort: 5173, sessionCache } as const;
      let t = performance.now();
      const first = await buildExtension(dir, devOptions);
      const firstMs = Math.round(performance.now() - t);
      const manifestBefore = await Bun.file(first.manifestPath).text();
      const saved = first.entrypoints.find((e) => e.inputPath.startsWith(dir) && /\.[cm]?[tj]sx?$/.test(e.inputPath))?.inputPath;
      let rebuildMs: number | undefined;
      let manifestStable: boolean | undefined;
      if (saved) {
        t = performance.now();
        const second = await buildExtension(dir, { ...devOptions, changedFiles: [saved] });
        rebuildMs = Math.round(performance.now() - t);
        manifestStable = (await Bun.file(second.manifestPath).text()) === manifestBefore;
      }
      result.dev = { ok: true, firstMs, ...(rebuildMs === undefined ? {} : { rebuildMs }), ...(manifestStable === undefined ? {} : { manifestStable }) };
    } catch (e) {
      result.dev = { ok: false, error: failure(e) };
    }
  }
  return result;
}

if (import.meta.main) {
  const wanted = Bun.argv.slice(2).filter((a) => !a.startsWith("--"));
  const cases = wanted.length ? CASES.filter((c) => wanted.includes(c.id)) : CASES;
  const results: CaseResult[] = [];
  for (const c of cases) results.push(await runCase(c));

  console.log("\n| Project | Original | extkit | Speed-up | Files (orig / extkit) | Manifest | Warnings |\n| --- | ---: | ---: | ---: | :---: | --- | ---: |");
  for (const r of results) {
    const o = r.original?.coldMs.length ? median(r.original.coldMs) : undefined;
    const e = r.extkit?.coldMs.length ? median(r.extkit.coldMs) : undefined;
    const man = !r.manifest ? "n/a" : r.manifest.permissionsEqual && r.manifest.matchesEqual && !r.manifest.missing.length ? "same" : "differs";
    console.log(
      `| ${r.id} | ${o ? Math.round(o) + " ms" : "failed"} | ${e ? Math.round(e) + " ms" : "failed"} | ${o && e ? (o / e).toFixed(1) + "x" : "-"} | ${r.original?.stats.files ?? "-"} / ${r.extkit?.stats.files ?? "-"} | ${man} | ${r.migration?.warnings.length ?? "-"} |`,
    );
  }
  // CI writes to its results folder and leaves the committed file alone.
  const file = process.env.BENCH_RESULTS_DIR ? join(process.env.BENCH_RESULTS_DIR, "case-studies.json") : join(BENCH_ROOT, "case-studies.json");
  const previous = existsSync(file) && wanted.length ? (JSON.parse(readFileSync(file, "utf8")) as { results: CaseResult[] }).results : [];
  const merged = [...previous.filter((p) => !results.some((r) => r.id === p.id)), ...results];
  await Bun.write(
    file,
    JSON.stringify(
      { date: new Date().toISOString().slice(0, 10), bun: Bun.version, iterations: ITERATIONS, platform: `${process.platform}-${process.arch}`, results: merged },
      null,
      2,
    ) + "\n",
  );
  if (!process.env.CASE_KEEP) await rm(WORK, { recursive: true, force: true });
}
