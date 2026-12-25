import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfig } from "../../src/config";
import { median } from "../case-study-lib";
import { EXTKIT_CLI } from "../runners";
import { cleanEnv, dirBytes, findOriginalOutput, renderSummary, summarize, validateEntry, type Entry, type Result } from "./index-lib";

/**
 * Weekly migration index: clone each listed open-source extension, build it with its own tool, migrate it with
 * `extkit migrate --write`, build it with ExtKit, and record one verdict per extension.
 *
 *   bun run build:cli && bun bench/index/run.ts [--dry-run] [--list extensions.json] [--only owner/name ...] [--out dir]
 *
 * Third-party code runs here. Every project gets its own folder under the work directory and its own HOME; installs use
 * `--ignore-scripts`; the shell environment is not passed on. Still, run it on a machine or account with nothing valuable on it.
 * `--dry-run` prints what would be cloned and runs nothing. Env: BENCH_ITERATIONS (default 3), INDEX_CLONE_BASE (default https://github.com/).
 */
const args = Bun.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const dryRun = args.includes("--dry-run");
const listFile = resolve(flag("--list") ?? join(import.meta.dir, "extensions.json"));
const outDir = resolve(flag("--out") ?? join(import.meta.dir, "results"));
const only = args.flatMap((a, i) => (args[i - 1] === "--only" ? [a] : []));
const WORK = resolve(process.env.INDEX_WORK ?? join(import.meta.dir, ".work"));
const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 3);
const CLONE_BASE = process.env.INDEX_CLONE_BASE ?? "https://github.com/";

/** Where the current extension's full command output goes (the summary keeps only the last lines). */
let logFile: string | undefined;
const tail = (s: string) => s.split("\n").filter(Boolean).slice(-6).join("\n");

async function sh(cmd: string[], cwd: string, env: Record<string, string>, timeoutMs = 600_000) {
  const p = Bun.spawn(cmd, { cwd, env, stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const ok = (await p.exited) === 0;
  if (logFile) await appendFile(logFile, `$ ${cmd.join(" ")}  (in ${cwd})\nexit ${ok ? 0 : "non-zero"}\n${out}\n${err}\n\n`);
  return { ok, text: tail(err || out) };
}

async function timed(cmd: string[], cwd: string, env: Record<string, string>) {
  const t0 = performance.now();
  const r = await sh(cmd, cwd, env);
  return { ...r, ms: performance.now() - t0 };
}

async function runEntry(e: Entry): Promise<Result> {
  const res: Result = { repo: e.repo, tool: e.tool, verdict: "pass" };
  const root = join(WORK, e.repo.replace("/", "__"));
  const home = join(root, ".home");
  const repoDir = join(root, "repo");
  await rm(root, { recursive: true, force: true });
  await mkdir(home, { recursive: true });
  const env = { ...cleanEnv(process.env, home), ...(e.env ?? {}) };
  await mkdir(join(outDir, "logs"), { recursive: true });
  logFile = join(outDir, "logs", `${e.repo.replace("/", "__")}.log`);
  await rm(logFile, { force: true });

  // 1. Clone at the pinned commit (or the default branch, recording what it was).
  const url = `${CLONE_BASE}${e.repo}.git`;
  let r = e.sha
    ? await sh(["sh", "-c", `git init -q repo && cd repo && git fetch -q --depth 1 "$0" "$1" && git checkout -q FETCH_HEAD`, url, e.sha], root, env)
    : await sh(["git", "clone", "-q", "--depth", "1", url, "repo"], root, env);
  if (!r.ok) return { ...res, verdict: "clone-failed", cause: r.text };
  const head = await sh(["git", "rev-parse", "HEAD"], repoDir, env);
  res.sha = head.text.trim();

  const dir = e.subdir ? join(repoDir, e.subdir) : repoDir;
  if (!existsSync(join(dir, "package.json"))) return { ...res, verdict: "clone-failed", cause: `no package.json in ${e.subdir ?? "repo root"}` };

  // 2. Install, without running the projects' install scripts.
  // Scripts run only for entries that opt in, because a build may need them (native binaries, generated files).
  r = await sh(["bun", "install", ...(e.installScripts ? [] : ["--ignore-scripts"])], dir, env);
  if (!r.ok) return { ...res, verdict: "install-failed", cause: r.text };

  // 3. The original tool's own build.
  const script = e.buildScript ?? "build";
  const times: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const b = await timed(e.buildCmd ?? ["bun", "run", script], dir, env);
    if (!b.ok) return { ...res, verdict: "original-failed", cause: b.text };
    times.push(b.ms);
  }
  res.originalMs = median(times);
  const original = findOriginalOutput(dir, e.outDir ? [e.outDir] : undefined);
  if (!original) return { ...res, verdict: "original-failed", cause: "no manifest.json in the usual output folders" };
  res.originalBytes = dirBytes(original);

  // 4. Migrate, then build with ExtKit.
  r = await sh(["bun", EXTKIT_CLI, "migrate", dir, "--write", "--no-bun-check"], dir, env);
  if (!r.ok) return { ...res, verdict: "migrate-failed", cause: r.text };
  r = await sh(["bun", "install", ...(e.installScripts ? [] : ["--ignore-scripts"])], dir, env);
  if (!r.ok) return { ...res, verdict: "migrate-failed", cause: `install after migrate: ${r.text}` };
  const ext: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const b = await timed(["bun", EXTKIT_CLI, "build", dir], dir, env);
    if (!b.ok) return { ...res, verdict: "extkit-build-failed", cause: b.text };
    ext.push(b.ms);
  }
  res.extkitMs = median(ext);
  const cfg = await loadConfig(dir);
  res.extkitBytes = dirBytes(cfg.outDir);

  // 5. Parity: the manifest ExtKit wrote must keep the original's permissions and content-script matches.
  const { diffManifests } = await import("../case-study-lib");
  const rd = (d: string) => JSON.parse(readFileSync(join(d, "manifest.json"), "utf8")) as Record<string, unknown>;
  const diff = diffManifests(rd(original), rd(cfg.outDir));
  if (!diff.permissionsEqual || !diff.matchesEqual || diff.missing.length) {
    return { ...res, verdict: "parity-differs", cause: `manifest: ${[!diff.permissionsEqual && "permissions", !diff.matchesEqual && "matches", diff.missing.length && `missing ${diff.missing.join(",")}`].filter(Boolean).join("; ")}` };
  }
  return res;
}

if (import.meta.main) {
  const list = JSON.parse(readFileSync(listFile, "utf8")) as { entries: Entry[] };
  const entries = list.entries.filter((e) => !only.length || only.includes(e.repo));
  const bad = entries.map(validateEntry).filter(Boolean);
  if (bad.length) {
    console.error(bad.join("\n"));
    process.exit(1);
  }
  if (dryRun) {
    for (const e of entries) console.log(`${e.tool.padEnd(8)} ${CLONE_BASE}${e.repo}.git ${e.sha ?? "(default branch)"}${e.subdir ? ` in ${e.subdir}` : ""}`);
    console.log(`\n${entries.length} extensions would be cloned into ${WORK}. Nothing was run.`);
    process.exit(0);
  }
  await mkdir(outDir, { recursive: true });
  const results: Result[] = [];
  for (const e of entries) {
    console.log(`${e.repo} ...`);
    const r = await runEntry(e).catch((err) => ({ repo: e.repo, tool: e.tool, verdict: "migrate-failed" as const, cause: String(err) }));
    console.log(`  ${r.verdict}${r.cause ? `: ${r.cause.split("\n")[0]}` : ""}`);
    results.push(r);
    await Bun.write(join(outDir, "results.json"), JSON.stringify({ date: new Date().toISOString().slice(0, 10), bun: Bun.version, platform: `${process.platform}-${process.arch}`, iterations: ITERATIONS, results }, null, 2) + "\n");
    if (!process.env.INDEX_KEEP) await rm(join(WORK, e.repo.replace("/", "__")), { recursive: true, force: true });
  }
  const summary = summarize(results);
  await Bun.write(join(outDir, "summary.md"), renderSummary(summary));
  console.log("\n" + renderSummary(summary));
}
