// `extkitjs/safari`: build, driver, install, and the step a person has to do. A stand-in for safaridriver (test/fixtures/fake-safaridriver.ts)
// answers, so no Safari is needed. The real Safari run is by hand: it needs a person to click, which is the point.
import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import { accessInstructions, launchSafariExtension } from "../src/safari";

/** Build with the source CLI, so these tests do not depend on a built dist/. */
const CLI = [process.execPath, join(import.meta.dir, "..", "src", "cli.ts")];
// Every test builds a project by running the CLI, which takes a few seconds on a busy machine.
setDefaultTimeout(60_000);

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
  delete process.env.FAKE_READY_AFTER;
  delete process.env.FAKE_LOG;
});

async function setup(): Promise<{ dir: string; driver: string; log: string }> {
  const root = await mkdtemp(join(tmpdir(), "extkit-safari-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  const driver = join(root, "safaridriver");
  await writeFile(driver, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures", "fake-safaridriver.ts")}" "$@"\n`);
  await chmod(driver, 0o755);
  const log = join(root, "driver.log");
  await writeFile(log, "");
  process.env.FAKE_LOG = log;
  return { dir, driver, log };
}

beforeEach(() => {
  delete process.env.FAKE_READY_AFTER;
});

// Safari is macOS only, and these tests drive a shell-script stand-in for safaridriver.
const macOnly = process.platform === "win32" ? test.skip : test;

macOnly("it builds for Safari, installs the folder through the driver and reports the id", async () => {
  const { dir, driver, log } = await setup();
  const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: false });
  expect(safari.outDir).toContain("safari-mv3");
  expect(safari.extensionId).toBe("com.apple.Safari.UnpackedExtensions.FAKE%20(UNSIGNED)");
  expect(safari.sessionId).toBe("S1");
  const lines = (await readFile(log, "utf8")).split("\n");
  expect(lines.find((l) => l.startsWith("POST /session/S1/webextension"))).toBe(`POST /session/S1/webextension ${JSON.stringify({ type: "path", path: safari.outDir })}`);
  expect(await safari.title()).toBe("A title");
  expect(await safari.url()).toBe("http://127.0.0.1/current");
  expect(await safari.screenshot()).toBe("cG5n");
  await safari.navigate("http://127.0.0.1:4000/");
  expect((await readFile(log, "utf8")).includes('POST /session/S1/url {"url":"http://127.0.0.1:4000/"}')).toBe(true);
  await safari.close();
  expect((await readFile(log, "utf8")).includes("DELETE /session/S1")).toBe(true);
});

macOnly("when the extension already works on the page, nothing is printed and nobody is waited for", async () => {
  const { dir, driver } = await setup();
  process.env.FAKE_READY_AFTER = "0";
  const said: string[] = [];
  const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: true, say: (t) => void said.push(t) });
  expect(await safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "document.documentElement.dataset.cs === 'ran'" })).toBe(0);
  expect(said).toEqual([]);
  await safari.close();
});

macOnly("when it does not yet, the instructions are printed once, and the test carries on by itself when the page shows the extension working", async () => {
  const { dir, driver } = await setup();
  process.env.FAKE_READY_AFTER = "14"; // six quick looks fail, then the person "clicks" a few looks later
  const said: string[] = [];
  const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: true, say: (t) => void said.push(t) });
  const waited = await safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "document.documentElement.dataset.cs === 'ran'", pollMs: 20 });
  expect(waited).toBeGreaterThan(0);
  expect(said).toHaveLength(2);
  expect(said[0]).toContain("not working on this site yet");
  expect(said[0]).toContain("Safari > Settings > Extensions");
  expect(said[0]).toContain("automation menu");
  expect(said[0]).toContain("Allow Unsigned Extensions");
  expect(said[0]).toContain("127.0.0.1:4000");
  expect(said[1]).toContain("Carrying on");
  await safari.close();
});

macOnly("with nobody at the machine it fails at once, and the error carries the instructions", async () => {
  const { dir, driver } = await setup();
  process.env.FAKE_READY_AFTER = "1000000";
  const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: false });
  await expect(safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "false" })).rejects.toThrow("nobody is at the machine");
  await expect(safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "false", instructions: "Click the thing." })).rejects.toThrow("Click the thing.");
  await safari.close();
});

macOnly("a person who never does it: it gives up after the time asked and says what was waited for", async () => {
  const { dir, driver } = await setup();
  process.env.FAKE_READY_AFTER = "1000000";
  const said: string[] = [];
  const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: true, say: (t) => void said.push(t) });
  const started = Date.now();
  await expect(safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "false", timeoutMs: 400, pollMs: 40 })).rejects.toThrow("still had no access to http://127.0.0.1:4000/ after 0 seconds");
  expect(Date.now() - started).toBeLessThan(5000);
  expect(said).toHaveLength(1);
  await safari.close();
});

macOnly("closing also quits the Safari window of the session, which the driver leaves running", async () => {
  const { dir, driver } = await setup();
  const pidFile = join(dir, "..", "safari.pid");
  process.env.FAKE_SAFARI_PID_FILE = pidFile;
  try {
    const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: false });
    const pid = Number(await readFile(pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).not.toThrow(); // running
    await safari.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(() => process.kill(pid, 0)).toThrow(); // gone
  } finally {
    delete process.env.FAKE_SAFARI_PID_FILE;
  }
});

macOnly("a driver that cannot start is reported with the way to fix it", async () => {
  const { dir } = await setup();
  await expect(launchSafariExtension({ rootDir: dir, safaridriverPath: "/usr/bin/false", extkitCommand: CLI })).rejects.toThrow("safaridriver --enable");
});

test("the instructions name the site, and a page that is not an address still gives instructions", () => {
  expect(accessInstructions("https://app.example.com/x")).toContain("on app.example.com");
  expect(accessInstructions("not a url")).toContain("on not a url");
});

macOnly("the handle has a page with the shared actions, and it runs scripts through the driver", async () => {
  const { dir, driver, log } = await setup();
  const safari = await launchSafariExtension({ rootDir: dir, safaridriverPath: driver, extkitCommand: CLI, attended: false });
  try {
    expect(await safari.page.evaluate("6 * 7")).toBe(42);
    await safari.page.keyboard.press("Enter");
    const lines = (await readFile(log, "utf8")).split("\n");
    expect(lines.some((l) => l.startsWith("POST /session/S1/execute/async"))).toBe(true);
    expect(lines.some((l) => l.startsWith("POST /session/S1/actions"))).toBe(true);
  } finally {
    await safari.close();
  }
});

macOnly("outDir installs a build that exists as it is, and builds nothing", async () => {
  const { driver, log } = await setup();
  const built = await mkdtemp(join(tmpdir(), "extkit-safari-built-"));
  roots.push(built);
  await writeFile(join(built, "manifest.json"), "{}");
  // A command that would fail the test if the helper ran it.
  const safari = await launchSafariExtension({ outDir: built, safaridriverPath: driver, extkitCommand: ["false"], attended: false });
  try {
    expect(safari.outDir).toBe(built);
    expect((await readFile(log, "utf8")).includes(`POST /session/S1/webextension ${JSON.stringify({ type: "path", path: built })}`)).toBe(true);
  } finally {
    await safari.close();
  }
});

macOnly("outDir without a manifest is refused with what it should be", async () => {
  const { driver } = await setup();
  const empty = await mkdtemp(join(tmpdir(), "extkit-safari-empty-"));
  roots.push(empty);
  await expect(launchSafariExtension({ outDir: empty, safaridriverPath: driver, extkitCommand: ["false"], attended: false })).rejects.toThrow("no manifest.json");
});
