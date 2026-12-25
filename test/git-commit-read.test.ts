import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitCommit } from "../src/build/build-info";

const run = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};
const sh = (dir: string) => run(dir, "rev-parse", "--short=7", "HEAD");

async function repo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "extkit-git-")));
  run(dir, "init", "-q", "-b", "main");
  await Bun.write(join(dir, "a.txt"), "a\n");
  run(dir, "add", "a.txt");
  run(dir, "commit", "-q", "-m", "one");
  return dir;
}

test("reads a loose branch ref, a packed ref, a detached HEAD, and a subfolder of the checkout", async () => {
  const dir = await repo();
  try {
    expect(gitCommit(dir)).toBe(sh(dir));
    await mkdir(join(dir, "sub", "deep"), { recursive: true });
    expect(gitCommit(join(dir, "sub", "deep"))).toBe(sh(dir));
    run(dir, "pack-refs", "--all", "--prune");
    expect(gitCommit(dir)).toBe(sh(dir));
    const full = run(dir, "rev-parse", "HEAD");
    run(dir, "checkout", "-q", "--detach", full);
    expect(gitCommit(dir)).toBe(sh(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("follows a linked worktree, where .git is a file", async () => {
  const dir = await repo();
  const wt = `${dir}-wt`;
  try {
    run(dir, "worktree", "add", "-q", "-b", "other", wt);
    await Bun.write(join(wt, "b.txt"), "b\n");
    run(wt, "add", "b.txt");
    run(wt, "commit", "-q", "-m", "two");
    expect(gitCommit(wt)).toBe(sh(wt));
    expect(gitCommit(wt)).not.toBe(sh(dir));
  } finally {
    await rm(wt, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test("is undefined outside a checkout and before the first commit", async () => {
  const plain = await realpath(await mkdtemp(join(tmpdir(), "extkit-nogit-")));
  const fresh = await realpath(await mkdtemp(join(tmpdir(), "extkit-fresh-")));
  try {
    expect(gitCommit(plain)).toBeUndefined();
    run(fresh, "init", "-q", "-b", "main");
    expect(gitCommit(fresh)).toBeUndefined();
  } finally {
    await rm(plain, { recursive: true, force: true });
    await rm(fresh, { recursive: true, force: true });
  }
});
