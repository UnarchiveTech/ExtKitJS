// A record of each build, kept next to the build folder (never inside it, so it does not end up in a store zip).
import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface BuildChange {
  added: string[];
  removed: string[];
  changed: string[];
  /** Total size now minus total size before, in bytes. */
  bytesDelta: number;
}

export interface BuildInfo {
  builtAt: string;
  browser: string;
  manifestVersion: number;
  version: string;
  mode: string;
  /** Short git commit of the project, when it is a git checkout. */
  commit?: string;
  fileCount: number;
  totalBytes: number;
  /** Size in bytes of every file in the build, by path inside the build folder. */
  files: Record<string, number>;
  /** What differs from the build before this one; absent for the first build. */
  sincePrevious?: BuildChange & { builtAt?: string };
}

/** Where the record of the build in `outDir` is kept: a sibling file, "dist/chrome-mv3.build-info.json". */
export const buildInfoPath = (outDir: string): string => `${outDir}.build-info.json`;

/** Where the previous build is kept when `keepPreviousBuild` is on: "dist/chrome-mv3-backup". */
export const backupDirFor = (outDir: string): string => `${outDir}-backup`;

/** Size of every file under `dir`, by path inside it. Empty when the folder does not exist. */
export async function listBuildFiles(dir: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (!existsSync(dir)) return out;
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) out[path] = (await stat(join(dir, path))).size;
    }
  };
  await walk("");
  return out;
}

export function diffBuilds(before: Record<string, number>, after: Record<string, number>): BuildChange {
  const added = Object.keys(after).filter((f) => !(f in before)).sort();
  const removed = Object.keys(before).filter((f) => !(f in after)).sort();
  const changed = Object.keys(after).filter((f) => f in before && before[f] !== after[f]).sort();
  const sum = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);
  return { added, removed, changed, bytesDelta: sum(after) - sum(before) };
}

export async function readBuildInfo(outDir: string): Promise<BuildInfo | undefined> {
  const file = Bun.file(buildInfoPath(outDir));
  if (!(await file.exists())) return undefined;
  try {
    return (await file.json()) as BuildInfo;
  } catch {
    return undefined;
  }
}

const kb = (n: number) => `${n < 0 ? "-" : "+"}${(Math.abs(n) / 1024).toFixed(1)} KB`;

/** One line for the terminal: "since the last build: 1 file added, 2 changed, +1.2 KB". */
export function describeChange(c: BuildChange): string {
  const parts = [
    c.added.length ? `${c.added.length} added` : "",
    c.removed.length ? `${c.removed.length} removed` : "",
    c.changed.length ? `${c.changed.length} changed` : "",
  ].filter(Boolean);
  if (parts.length === 0) return "since the last build: no changes";
  return `since the last build: ${parts.join(", ")} (${kb(c.bytesDelta)})`;
}

/**
 * The short commit id of the project's git checkout, read from `.git` without starting a process (starting `git`
 * took about 9 ms of a 55 ms build). Handles a branch ref, a packed ref, a detached HEAD and a linked worktree
 * (where `.git` is a file); anything it does not recognise falls back to `git rev-parse`.
 */
export function gitCommit(rootDir: string): string | undefined {
  try {
    const fromFiles = readGitHead(rootDir);
    if (fromFiles !== "unknown") return fromFiles;
  } catch {
    // fall through to git itself
  }
  try {
    const r = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: rootDir, stdout: "pipe", stderr: "ignore" });
    const text = r.exitCode === 0 ? r.stdout.toString().trim() : "";
    return text || undefined;
  } catch {
    return undefined;
  }
}

const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

/** The id, undefined when this is not a git checkout (or has no commit yet), or "unknown" when the layout is not one we read. */
function readGitHead(rootDir: string): string | undefined | "unknown" {
  let dir = resolve(rootDir);
  let gitDir: string | undefined;
  for (;;) {
    const candidate = join(dir, ".git");
    if (existsSync(candidate)) {
      if (statSync(candidate).isDirectory()) gitDir = candidate;
      else {
        // A linked worktree or submodule: ".git" holds "gitdir: <path>".
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(candidate, "utf8"));
        if (!m) return "unknown";
        gitDir = resolve(dir, m[1]!.trim());
      }
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
  let sha: string | undefined;
  if (SHA.test(head)) sha = head;
  else {
    const m = /^ref:\s*(\S+)$/.exec(head);
    if (!m) return "unknown";
    const ref = m[1]!;
    // A linked worktree keeps its refs in the main repository (the "commondir").
    let common = gitDir;
    const commonFile = join(gitDir, "commondir");
    if (existsSync(commonFile)) common = resolve(gitDir, readFileSync(commonFile, "utf8").trim());
    for (const base of [gitDir, common]) {
      const loose = join(base, ref);
      if (existsSync(loose)) {
        const v = readFileSync(loose, "utf8").trim();
        if (SHA.test(v)) sha = v;
        else return "unknown";
        break;
      }
    }
    if (!sha) {
      const packed = join(common, "packed-refs");
      if (existsSync(packed)) {
        for (const line of readFileSync(packed, "utf8").split("\n")) {
          const [id, name] = line.trim().split(" ");
          if (name === ref && id && SHA.test(id)) sha = id;
        }
      }
    }
    if (!sha) return existsSync(join(common, "refs")) ? undefined : "unknown"; // a branch with no commit yet
  }
  return sha.slice(0, 7);
}

export async function createBuildInfo(args: {
  rootDir: string;
  outDir: string;
  before: Record<string, number>;
  previous: BuildInfo | undefined;
  browser: string;
  manifestVersion: number;
  version: string;
  mode: string;
}): Promise<BuildInfo> {
  const files = await listBuildFiles(args.outDir);
  const commit = gitCommit(args.rootDir);
  const hadBefore = args.previous !== undefined || Object.keys(args.before).length > 0;
  return {
    builtAt: new Date().toISOString(),
    browser: args.browser,
    manifestVersion: args.manifestVersion,
    version: args.version,
    mode: args.mode,
    ...(commit ? { commit } : {}),
    fileCount: Object.keys(files).length,
    totalBytes: Object.values(files).reduce((a, b) => a + b, 0),
    files,
    ...(hadBefore
      ? { sincePrevious: { ...diffBuilds(args.before, files), ...(args.previous?.builtAt ? { builtAt: args.previous.builtAt } : {}) } }
      : {}),
  };
}
