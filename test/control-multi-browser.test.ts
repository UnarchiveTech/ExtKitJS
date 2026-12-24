import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getControlSessionPath,
  listControlSessionBrowsers,
  sendControlCommand,
  sendControlCommandToAll,
  startControlBridge,
  type ControlBridgeHandle,
} from "../src/dev/control-bridge";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function start(dir: string, browser: string): Promise<ControlBridgeHandle> {
  return startControlBridge({
    rootDir: dir,
    browser,
    onCommand: async (action) => (action === "reload" ? { reloaded: browser } : { echo: browser }),
  });
}

async function twoBrowsers() {
  const dir = await mkdtemp(join(tmpdir(), "extkit-multi-"));
  dirs.push(dir);
  const chrome = await start(dir, "chrome");
  const firefox = await start(dir, "firefox");
  return { dir, chrome, firefox };
}

test("each browser gets its own session file, and the plain one is the last started", async () => {
  const { dir, chrome, firefox } = await twoBrowsers();
  try {
    expect(await listControlSessionBrowsers(dir)).toEqual(["chrome", "firefox"]);
    expect((await Bun.file(getControlSessionPath(dir, "chrome")).json()).token).toBe(chrome.session.token);
    expect((await Bun.file(getControlSessionPath(dir)).json()).token).toBe(firefox.session.token);
  } finally {
    await chrome.stop();
    await firefox.stop();
  }
  expect(await listControlSessionBrowsers(dir)).toEqual([]);
  expect(await Bun.file(getControlSessionPath(dir)).exists()).toBe(false);
});

test("a command goes to the named browser, and without a name to the one started last", async () => {
  const { dir, chrome, firefox } = await twoBrowsers();
  try {
    const c = await sendControlCommand<{ reloaded: string }>(dir, "reload", {}, { browser: "chrome" });
    expect(c.result?.reloaded).toBe("chrome");
    const last = await sendControlCommand<{ reloaded: string }>(dir, "reload");
    expect(last.result?.reloaded).toBe("firefox");
  } finally {
    await chrome.stop();
    await firefox.stop();
  }
});

test("a browser with no session is a clear error that lists what is running", async () => {
  const { dir, chrome, firefox } = await twoBrowsers();
  try {
    await expect(sendControlCommand(dir, "reload", {}, { browser: "edge" })).rejects.toThrow(/No dev session is running for edge\. Running: chrome, firefox/);
  } finally {
    await chrome.stop();
    await firefox.stop();
  }
});

test("all reaches every browser and reports each answer, and one failing browser makes the result not ok", async () => {
  const { dir, chrome, firefox } = await twoBrowsers();
  try {
    const res = await sendControlCommandToAll(dir, "reload");
    expect(res.ok).toBe(true);
    expect(res.result.browsers["chrome"]?.result).toEqual({ reloaded: "chrome" });
    expect(res.result.browsers["firefox"]?.result).toEqual({ reloaded: "firefox" });
    // Chrome's server goes away but its session file stays behind (a crashed dev server).
    const stale = await Bun.file(getControlSessionPath(dir, "chrome")).text();
    await chrome.stop();
    await Bun.write(getControlSessionPath(dir, "chrome"), stale);
    const partial = await sendControlCommandToAll(dir, "reload");
    expect(partial.ok).toBe(false);
    expect(partial.error).toBe("Failed for: chrome");
    expect(partial.result.browsers["firefox"]?.ok).toBe(true);
  } finally {
    await firefox.stop();
  }
});

test("all with nothing running says so", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-multi-"));
  dirs.push(dir);
  await expect(sendControlCommandToAll(dir, "reload")).rejects.toThrow(/No dev session is running/);
});

async function cli(...args: string[]) {
  const proc = Bun.spawn([process.execPath, "run", join(import.meta.dir, "..", "src", "cli.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

test("extkit reload -b chrome,firefox and --all print one answer per browser", async () => {
  const { dir, chrome, firefox } = await twoBrowsers();
  try {
    for (const args of [["-b", "chrome,firefox"], ["--all"]]) {
      const run = await cli("reload", dir, ...args);
      expect(run.code, run.err).toBe(0);
      expect(Object.keys(JSON.parse(run.out).result.browsers).sort()).toEqual(["chrome", "firefox"]);
    }
    const one = await cli("reload", dir, "-b", "chrome");
    expect(JSON.parse(one.out).result).toEqual({ reloaded: "chrome" });
    const missing = await cli("reload", dir, "-b", "edge");
    expect(missing.code).not.toBe(0);
  } finally {
    await chrome.stop();
    await firefox.stop();
  }
}, 30000);
