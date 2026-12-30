import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getControlSessionPath, readControlSession, startControlBridge } from "../src/dev/control-bridge";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const tmp = async (prefix: string) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

test("setDebugUrl records the dev browser's DevTools address in the session files", async () => {
  const dir = await tmp("extkit-debugurl-");
  const bridge = await startControlBridge({ rootDir: dir, browser: "chrome" });
  try {
    expect((await readControlSession(dir))?.debugUrl).toBeUndefined();
    await bridge.setDebugUrl("http://127.0.0.1:9222");
    expect((await readControlSession(dir))?.debugUrl).toBe("http://127.0.0.1:9222");
    expect((await readControlSession(dir, "chrome"))?.debugUrl).toBe("http://127.0.0.1:9222");
    expect((await readControlSession(dir))?.token).toBe(bridge.session.token); // the rest of the file is kept
  } finally {
    await bridge.stop();
  }
});

test("setDebugUrl does not rewrite a session file that another dev session has taken over", async () => {
  const dir = await tmp("extkit-debugurl-");
  const bridge = await startControlBridge({ rootDir: dir });
  try {
    const path = getControlSessionPath(dir);
    const other = { ...bridge.session, token: "another-session", debugUrl: undefined };
    await writeFile(path, JSON.stringify(other));
    await bridge.setDebugUrl("http://127.0.0.1:9222");
    expect(await readFile(path, "utf8")).not.toContain("9222");
  } finally {
    await bridge.stop();
  }
});

// Windows cannot send SIGINT to a child process: Bun ends it outright, so its Ctrl-C handler never runs (exit code null).
test.skipIf(process.platform === "win32")("Ctrl-C removes the control session file instead of leaving it pointing at a dead port", async () => {
  const dir = await tmp("extkit-sigint-");
  await cp(join(import.meta.dir, "..", "examples", "chrome-mv3-basic"), dir, {
    recursive: true,
    filter: (src) => !src.includes("node_modules") && !src.includes("dist") && !src.includes(".extkit"),
  });
  const proc = Bun.spawn(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "dev", dir], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  try {
    const session = getControlSessionPath(dir);
    // The Ctrl-C handler is registered once startup has printed its "watching" line.
    const decoder = new TextDecoder();
    let out = "";
    const reader = proc.stdout.getReader();
    const deadline = Date.now() + 20_000;
    while (!out.includes("watching") && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), Bun.sleep(500).then(() => undefined)]);
      if (chunk && !chunk.done) out += decoder.decode(chunk.value);
      if (chunk?.done) break;
    }
    expect(out).toContain("watching");
    expect(existsSync(session)).toBe(true);
    proc.kill("SIGINT");
    await Promise.race([proc.exited, Bun.sleep(10_000)]);
    expect(proc.exitCode).toBe(0);
    expect(existsSync(session)).toBe(false);
  } finally {
    proc.kill("SIGKILL");
  }
}, 40_000);

test.skipIf(process.platform === "win32")("kill (SIGTERM) removes the control session file too", async () => {
  const dir = await tmp("extkit-sigterm-");
  await cp(join(import.meta.dir, "..", "examples", "chrome-mv3-basic"), dir, {
    recursive: true,
    filter: (src) => !src.includes("node_modules") && !src.includes("dist") && !src.includes(".extkit"),
  });
  const proc = Bun.spawn(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "dev", dir], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  try {
    const session = getControlSessionPath(dir);
    // The Ctrl-C handler is registered once startup has printed its "watching" line.
    const decoder = new TextDecoder();
    let out = "";
    const reader = proc.stdout.getReader();
    const deadline = Date.now() + 20_000;
    while (!out.includes("watching") && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), Bun.sleep(500).then(() => undefined)]);
      if (chunk && !chunk.done) out += decoder.decode(chunk.value);
      if (chunk?.done) break;
    }
    expect(out).toContain("watching");
    expect(existsSync(session)).toBe(true);
    proc.kill("SIGTERM");
    await Promise.race([proc.exited, Bun.sleep(10_000)]);
    expect(proc.exitCode).toBe(0);
    expect(existsSync(session)).toBe(false);
  } finally {
    proc.kill("SIGKILL");
  }
}, 40_000);

test("a failed rebuild keeps the file, line and column the bundler reported", async () => {
  const { formatBuildErrorSummary } = await import("../src/dev/index");
  const err = Object.assign(new Error("Bundle failed"), {
    errors: [{ message: "Unexpected end of input", position: { file: `${process.cwd()}/entrypoints/popup.css`, line: 7, column: 1, lineText: ".a {" } }],
  });
  const text = formatBuildErrorSummary(err);
  expect(text).toContain("entrypoints/popup.css:7:1");
  expect(text).toContain("Unexpected end of input");
});
