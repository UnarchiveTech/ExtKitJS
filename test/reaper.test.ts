// Browsers that were started must not outlive the run: stopped by name of their profile folder, and when the process that started them exits.
import { expect, test } from "bun:test";
import { escapeForPattern, killTrackedBrowsers, sweepProfile, trackBrowser, trackedBrowserCount } from "../src/browsers/reaper";

const posix = process.platform !== "win32";
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const unique = () => `/tmp/extkit-reaper-${Math.random().toString(36).slice(2)}.d`;

test("a folder name is matched as written", () => {
  expect(escapeForPattern("/tmp/a.b+c(1)")).toBe("/tmp/a\\.b\\+c\\(1\\)");
});

test.skipIf(!posix)("what is written down is stopped, with a helper that only has the profile folder on its command line", async () => {
  const dir = unique();
  const parent = Bun.spawn(["sh", "-c", `sleep 30; true # ${dir}`]);
  const helper = Bun.spawn(["sh", "-c", `sleep 31; true # ${dir}`]); // stands for a renderer of the browser
  const before = trackedBrowserCount();
  trackBrowser(parent.pid, dir);
  expect(trackedBrowserCount()).toBe(before + 1);
  killTrackedBrowsers();
  await parent.exited;
  expect(alive(parent.pid)).toBe(false);
  await helper.exited; // stopped by the sweep of the folder
  expect(alive(helper.pid)).toBe(false);
  expect(trackedBrowserCount()).toBe(0);
});

test.skipIf(!posix)("a sweep of a folder stops only the processes that name it", async () => {
  const mine = unique();
  const other = unique();
  const a = Bun.spawn(["sh", "-c", `sleep 30; true # ${mine}`]);
  const b = Bun.spawn(["sh", "-c", `sleep 30; true # ${other}`]);
  sweepProfile(mine);
  await a.exited;
  expect(alive(b.pid)).toBe(true);
  b.kill();
  await b.exited;
});

test.skipIf(!posix)("a browser still running when the process exits is stopped", async () => {
  const dir = unique();
  const script = `import { trackBrowser } from ${JSON.stringify(new URL("../src/browsers/reaper.ts", import.meta.url).pathname)};
const p = Bun.spawn(["sh", "-c", "sleep 30; true # " + ${JSON.stringify(dir)}]);
p.unref();
trackBrowser(p.pid, ${JSON.stringify(dir)});
console.log(p.pid);`;
  const run = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
  const pid = Number((await new Response(run.stdout).text()).trim());
  await run.exited;
  for (let i = 0; i < 40 && alive(pid); i++) await Bun.sleep(50);
  expect(alive(pid)).toBe(false);
});

test.skipIf(!posix)("a browser is stopped when the run is stopped with a signal", async () => {
  const dir = unique();
  const script = `import { trackBrowser } from ${JSON.stringify(new URL("../src/browsers/reaper.ts", import.meta.url).pathname)};
const p = Bun.spawn(["sh", "-c", "sleep 30; true # " + ${JSON.stringify(dir)}]);
p.unref();
trackBrowser(p.pid, ${JSON.stringify(dir)});
console.log(p.pid);
setInterval(() => {}, 1000);`;
  const run = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
  const reader = run.stdout.getReader();
  const pid = Number(new TextDecoder().decode((await reader.read()).value).trim());
  expect(alive(pid)).toBe(true);
  run.kill("SIGTERM");
  expect(await run.exited).toBe(143);
  for (let i = 0; i < 40 && alive(pid); i++) await Bun.sleep(50);
  expect(alive(pid)).toBe(false);
});
