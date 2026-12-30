// `.extkit/ready.json` and `extkit wait`: a script that starts `extkit dev` in the background waits for the file instead of sleeping.
import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDevServer } from "../src";
import { getReadyFilePath, parseElapsed, processStartTime, removeReadyFile, waitForReady, writeReadyFile } from "../src/dev/ready-file";
import { aiHelp } from "../src/cli/help";

const dirs: string[] = [];
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "extkit-ready-"));
  dirs.push(d);
  return d;
};
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const base = { browser: "chrome", port: 5173, origin: "http://127.0.0.1:5173", outDir: "/x/dist/chrome-mv3" };
const noSleep = async () => undefined;

test("the file holds the session's facts and is written for the latest session and for the browser", async () => {
  const root = await temp();
  await writeReadyFile(root, { ...base, extensionId: "abc", debugPort: 9222 });
  const info = JSON.parse(await Bun.file(getReadyFilePath(root)).text());
  expect(info).toMatchObject({ ready: true, pid: process.pid, browser: "chrome", port: 5173, extensionId: "abc", debugPort: 9222, controlSession: ".extkit/control-session-chrome.json" });
  expect(typeof info.readyAt).toBe("string");
  expect(JSON.parse(await Bun.file(getReadyFilePath(root, "chrome")).text()).pid).toBe(process.pid);
  expect(() => getReadyFilePath(root, "../x")).toThrow("Invalid browser name");
});

test("a live session is returned at once; a missing file is waited for until the time is up", async () => {
  const root = await temp();
  await expect(waitForReady(root, { timeoutMs: 300, pollMs: 20 })).rejects.toThrow("was not written");
  await writeReadyFile(root, base);
  expect((await waitForReady(root, { timeoutMs: 300 })).port).toBe(5173);
});

test("a file that appears while waiting is picked up", async () => {
  const root = await temp();
  let polls = 0;
  const info = await waitForReady(root, {
    sleep: async () => {
      if (++polls === 3) await writeReadyFile(root, base);
    },
  });
  expect(polls).toBe(3);
  expect(info.origin).toBe(base.origin);
});

test("a file left by a session that is gone is not taken for a live one, nor is a pid another program took", async () => {
  const root = await temp();
  await writeReadyFile(root, { ...base, pid: 999_999 });
  let clock = 0;
  const gone = waitForReady(root, { timeoutMs: 100, sleep: async (ms) => void (clock += ms), now: () => clock, isAlive: () => false });
  await expect(gone).rejects.toThrow("is no longer running");
  // Alive pid, but that process started long after the session did: someone else's process. (Windows has no `ps`, so the start time is not recorded there.)
  if (process.platform === "win32") return;
  await writeReadyFile(root, base);
  const reused = waitForReady(root, { timeoutMs: 100, sleep: async (ms) => void (clock += ms), now: () => clock, isAlive: () => true, startTime: async () => Date.now() + 3_600_000 });
  await expect(reused).rejects.toThrow("is no longer running");
});

test("removing the file leaves another session's alone", async () => {
  const root = await temp();
  await writeReadyFile(root, { ...base, pid: 4242 });
  await removeReadyFile(root, "chrome", 1);
  expect(existsSync(getReadyFilePath(root))).toBe(true);
  await removeReadyFile(root, "chrome", 4242);
  expect(existsSync(getReadyFilePath(root))).toBe(false);
  expect(existsSync(getReadyFilePath(root, "chrome"))).toBe(false);
});

test("extkit dev writes the file when it is ready and removes it when it stops, and `extkit wait` prints it", async () => {
  const root = await temp();
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "r", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.ts"), `export default { manifest: { name: "Ready probe", version: "0.1.0", description: "d" } };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), "<!doctype html><title>p</title><p>hi</p>\n");
  const dev = await startDevServer(root);
  try {
    const info = JSON.parse(await Bun.file(getReadyFilePath(root)).text());
    expect(info).toMatchObject({ ready: true, pid: process.pid, port: dev.port, browser: "chrome" });
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "wait", root, "--timeout", "5", "--json"], { stdout: "pipe", stderr: "pipe" });
    const out = JSON.parse(await new Response(proc.stdout).text());
    const code = await proc.exited;
    expect(JSON.stringify(out)).not.toContain("error");
    expect(code).toBe(0);
    expect(out.port).toBe(dev.port);
  } finally {
    await dev.stop();
  }
  await Bun.sleep(100);
  expect(existsSync(getReadyFilePath(root))).toBe(false);
}, 30_000);

test("`extkit wait` fails with exit code 1 and a JSON answer when nothing is running", async () => {
  const root = await temp();
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "wait", root, "--timeout", "1", "--json"], { stdout: "pipe", stderr: "pipe" });
  const out = JSON.parse(await new Response(proc.stdout).text());
  expect(await proc.exited).toBe(1);
  expect(out.ready).toBe(false);
  expect(out.error).toContain("No dev session became ready");
});

test("--ai-help lists every command with its usage, and says where the ready file is", () => {
  const help = aiHelp() as { commands: Array<{ name: string }>; contracts: { readyFile: { path: string } } };
  const names = help.commands.map((c) => c.name);
  for (const name of ["dev", "wait", "build", "audit", "loop"]) expect(names).toContain(name);
  expect(help.contracts.readyFile.path).toContain(".extkit/ready.json");
  const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "--ai-help"]);
  expect(JSON.parse(out.stdout.toString()).name).toBe("extkit");
});

test("ps elapsed times are read in every form, and a running process has a start time close to now", async () => {
  expect(parseElapsed("05:07")).toBe(307_000);
  expect(parseElapsed(" 01:02:03 ")).toBe(3_723_000);
  expect(parseElapsed("2-03:04:05")).toBe(((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000);
  expect(parseElapsed("nonsense")).toBeUndefined();
  if (process.platform !== "win32") {
    const started = await processStartTime(process.pid);
    expect(started).toBeLessThanOrEqual(Date.now());
    expect(await processStartTime(2_000_000_000)).toBeUndefined();
  }
});
