// Runs test files in parallel, as many at once as the machine can take. Each file is its own `bun test` process (browsers do not share a process anyway), a new one starts
// only while fewer than `max` run and the one-minute load average per CPU is under 0.85, so a busy machine (another suite, a CI runner shared with other jobs) gets fewer
// browsers instead of every launch slowing down and timing out. One file always runs, so the suite always moves on. Files that match a `serial` pattern (the ones that use the
// system clipboard, for example) never run at the same time as each other. The result of each file is written down (`.extkit/test-runs.json`), so a later run can do only the
// files that failed (`failed`) or skip the ones that passed when nothing in the project has changed since (`skipUnchanged`).
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { cpus, loadavg } from "node:os";
import { join, relative } from "node:path";

export const LOAD_LIMIT = 0.85;

export function defaultMax(cpuCount: number, env: Record<string, string | undefined> = process.env): number {
  const asked = Number(env.EXTKIT_TEST_JOBS);
  if (Number.isInteger(asked) && asked > 0) return asked;
  return Math.min(4, Math.max(1, Math.floor(cpuCount / 2)));
}

/** Whether one more file may start now. `load` is the one-minute load average (0 where the system has none, as on Windows). */
export function mayStart(running: number, max: number, load: number, cpuCount: number): boolean {
  if (running === 0) return true;
  if (running >= max) return false;
  return load / cpuCount < LOAD_LIMIT;
}

/** The position in `queue` of the file to start next, or -1 for none: the first one that may start (a serial file only when no other serial file runs). */
export function nextFile(queue: string[], isSerial: (file: string) => boolean, running: { count: number; serial: number }, max: number, load: number, cpuCount: number): number {
  if (queue.length === 0 || !mayStart(running.count, max, load, cpuCount)) return -1;
  return queue.findIndex((file) => running.serial === 0 || !isSerial(file));
}

/** Whether a file is one of the serial ones: a pattern with `*`, `?` or `{` is a glob on the path; any other is a part of the path. */
export function matchesSerial(file: string, patterns: string[]): boolean {
  const path = file.replaceAll("\\", "/");
  return patterns.some((pattern) => (/[*?{]/.test(pattern) ? new Bun.Glob(pattern).match(path) || new Bun.Glob(pattern).match(path.split("/").pop() ?? path) : path.includes(pattern)));
}

const IGNORED = new Set(["node_modules", "dist", ".extkit", ".git", ".extension", ".output", ".wxt", "coverage"]);

/**
 * A hash of the project: the path and the content of every file except the ones that a build or a run makes (`node_modules`, `dist`, `.extkit`, `.git`...). If it is the same as
 * when a file last passed, nothing that the test could have read (its own file, a helper, the extension's sources, the config, the lock file) has changed. It is not finer than that:
 * a change to any file in the project makes every file run again.
 */
export async function projectFingerprint(root: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha1");
  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!IGNORED.has(entry.name)) await walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        const path = join(dir, entry.name);
        const info = await stat(path);
        hasher.update(relative(root, path));
        // A big file (a fixture, a binary) counts by its size and time, not by reading all of it.
        hasher.update(info.size > 2_000_000 ? `${info.size}:${info.mtimeMs}` : await readFile(path));
      }
    }
  };
  await walk(root);
  return hasher.digest("hex");
}

export interface RunState {
  files: Record<string, { passed: boolean; fingerprint: string; at: string }>;
}

const stateFile = (root: string) => join(root, ".extkit", "test-runs.json");

export async function readRunState(root: string): Promise<RunState> {
  try {
    const parsed = JSON.parse(await readFile(stateFile(root), "utf8")) as RunState;
    return parsed && typeof parsed === "object" && parsed.files ? parsed : { files: {} };
  } catch {
    return { files: {} };
  }
}

export async function writeRunState(root: string, state: RunState): Promise<void> {
  await mkdir(join(root, ".extkit"), { recursive: true });
  await writeFile(stateFile(root), JSON.stringify(state, null, 2) + "\n");
}

/** Which of the files to run: with `failed`, those that failed last time; with `skipUnchanged`, not those that passed with this fingerprint. */
export function selectFiles(files: string[], state: RunState, fingerprint: string, options: { failed?: boolean | undefined; skipUnchanged?: boolean | undefined }): { run: string[]; skipped: string[] } {
  const run: string[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const last = state.files[file];
    if (options.failed && !(last && !last.passed)) skipped.push(file);
    else if (options.skipUnchanged && last?.passed && last.fingerprint === fingerprint) skipped.push(file);
    else run.push(file);
  }
  return { run, skipped };
}

export interface RunTestFilesOptions {
  /** The project folder: where the files are looked for, where `bun test` runs and where `.extkit/test-runs.json` is kept. */
  root: string;
  /** The files, relative to `root`. */
  files: string[];
  /** Options for every `bun test` (`--timeout 60000`, `-t name`). */
  extra?: string[] | undefined;
  /** The most files at once. Default: `defaultMax`. */
  max?: number | undefined;
  /** Files that match (a glob, or a part of the path) never run at the same time as each other. */
  serial?: string[] | undefined;
  /** Only the files that failed in the last run. */
  failed?: boolean | undefined;
  /** Skip a file that passed in the last run when nothing in the project has changed since. */
  skipUnchanged?: boolean | undefined;
  env?: Record<string, string | undefined> | undefined;
  log?: ((line: string) => void) | undefined;
}

export interface RunTestFilesResult {
  /** 0 when every file that ran passed. */
  code: number;
  ran: string[];
  failed: string[];
  skipped: string[];
}

async function runFile(root: string, file: string, extra: string[], env: Record<string, string | undefined>): Promise<{ code: number; output: string; ms: number }> {
  const started = Date.now();
  const proc = Bun.spawn([process.execPath, "test", file, ...extra], { cwd: root, stdout: "pipe", stderr: "pipe", env: env as Record<string, string> });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output: out + err, ms: Date.now() - started };
}

export async function runTestFiles(options: RunTestFilesOptions): Promise<RunTestFilesResult> {
  const { root } = options;
  const log = options.log ?? ((line: string) => console.log(line));
  const extra = options.extra ?? [];
  const max = Math.max(1, options.max ?? defaultMax(cpus().length || 1));
  const serial = options.serial ?? [];
  const env = { ...process.env, ...options.env };
  const fingerprint = await projectFingerprint(root);
  const state = await readRunState(root);
  const { run, skipped } = selectFiles(options.files, state, fingerprint, options);
  if (options.failed && run.length === 0) log(skipped.length === options.files.length && Object.values(state.files).every((f) => f.passed) ? "No file failed in the last run." : "No file to run.");
  if (skipped.length > 0) log(`Skipped ${skipped.length} file${skipped.length === 1 ? "" : "s"}: ${options.failed ? "they did not fail last time" : "they passed and nothing in the project has changed since"}.`);

  const queue = [...run];
  const running = new Set<Promise<void>>();
  const counts = { count: 0, serial: 0 };
  const failed: string[] = [];
  const ran: string[] = [];
  while (queue.length > 0 || running.size > 0) {
    const at = nextFile(queue, (f) => matchesSerial(f, serial), counts, max, loadavg()[0] ?? 0, cpus().length || 1);
    if (at >= 0) {
      const file = queue.splice(at, 1)[0]!;
      const isSerial = matchesSerial(file, serial);
      counts.count++;
      if (isSerial) counts.serial++;
      const job: Promise<void> = runFile(root, file, extra, env).then((r) => {
        running.delete(job);
        counts.count--;
        if (isSerial) counts.serial--;
        ran.push(file);
        if (r.code !== 0) failed.push(file);
        state.files[file] = { passed: r.code === 0, fingerprint, at: new Date().toISOString() };
        log(`\n=== ${r.code === 0 ? "pass" : "FAIL"} ${file} (${(r.ms / 1000).toFixed(1)} s)`);
        log(r.code === 0 ? r.output.split("\n").filter((l) => /^ *\d+ (pass|fail|skip)/.test(l)).join("\n") : r.output);
      });
      running.add(job);
      // The load average moves slowly; leave it a moment to show the file just started before looking again.
      await Bun.sleep(1500);
      continue;
    }
    await Promise.race([...running, Bun.sleep(500)]);
  }
  if (ran.length > 0) await writeRunState(root, state);
  log(`\n${ran.length - failed.length} of ${ran.length} files passed${skipped.length ? `, ${skipped.length} skipped` : ""}, up to ${max} at a time.`);
  if (failed.length > 0) log(`Failed: ${failed.join(", ")}\nRun again with --failed to do only these.`);
  return { code: failed.length === 0 ? 0 : 1, ran, failed, skipped };
}

/** The test files of a project: `*.test.*` and `*.spec.*` outside `node_modules`, `dist` and the like, relative to `root`, sorted. */
export async function findTestFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for await (const rel of new Bun.Glob("**/*.{test,spec}.{ts,tsx,js,jsx,mts,mjs}").scan({ cwd: root, onlyFiles: true })) {
    if (rel.split(/[\\/]/).some((part) => IGNORED.has(part))) continue;
    if (existsSync(join(root, rel))) files.push(rel.replaceAll("\\", "/"));
  }
  return files.sort();
}
