// `launchTestExtension({ browser: "safari" })`, against the stand-in for safaridriver (test/fixtures/fake-safaridriver.ts): the handle, its windows, what it refuses,
// and the wait for the access that only a person can give. Real Safari is run by hand.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchTestExtension } from "../src/testing/runner";

setDefaultTimeout(30_000);
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
  delete process.env.FAKE_LOG;
});
const macOnly = process.platform === "win32" ? test.skip : test;

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "extkit-safari-test-"));
  roots.push(root);
  const built = join(root, "built");
  await Bun.write(join(built, "manifest.json"), "{}");
  const driver = join(root, "safaridriver");
  await writeFile(driver, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fixtures", "fake-safaridriver.ts")}" "$@"\n`);
  await chmod(driver, 0o755);
  const log = join(root, "driver.log");
  await writeFile(log, "");
  process.env.FAKE_LOG = log;
  return { root, driver, log, launch: (extra: Record<string, unknown> = {}) => launchTestExtension({ browser: "safari", rootDir: root, outDir: "built", safari: { safaridriverPath: driver, attended: false, extkitCommand: ["false"], ...extra } }) };
}

macOnly("the handle is Safari's, installs the build as it is and opens a page at a full address", async () => {
  const { launch, log, root } = await setup();
  const ext = await launch();
  try {
    expect(ext.browser).toBe("safari");
    expect(ext.outDir).toBe(join(root, "built"));
    expect(ext.extensionId).toBe("com.apple.Safari.UnpackedExtensions.FAKE%20(UNSIGNED)");
    const page = await ext.openPage("http://127.0.0.1:4000/");
    expect(page.url).toBe("http://127.0.0.1:4000/");
    expect(await page.evaluate("6 * 7")).toBe(42);
    const lines = (await readFile(log, "utf8")).split("\n");
    expect(lines.some((l) => l.startsWith('POST /session/S1/url {"url":"http://127.0.0.1:4000/"}'))).toBe(true);
  } finally {
    await ext.close();
  }
  expect((await readFile(log, "utf8")).includes("DELETE /session/S1")).toBe(true);
});

macOnly("a page of the extension by name is refused, because Safari's address for the extension changes", async () => {
  const { launch } = await setup();
  const ext = await launch();
  try {
    await expect(ext.openPage("popup")).rejects.toThrow("new address in every session");
  } finally {
    await ext.close();
  }
});

macOnly("what Safari cannot do rejects with a message that says so", async () => {
  const { launch } = await setup();
  const ext = await launch();
  try {
    await expect(ext.route("https://a.test/*", { json: {} })).rejects.toThrow("route is not available in Safari");
    await expect(ext.storage.get("k")).rejects.toThrow("storage.get is not available in Safari");
    await expect(ext.serviceWorker.evaluate("1")).rejects.toThrow("serviceWorker.evaluate is not available in Safari");
    const page = await ext.openPage("http://127.0.0.1:4000/");
    await expect(page.cdp.send("Page.enable")).rejects.toThrow("page.cdp.send is not available in Safari");
    await expect(page.setColorScheme("dark")).rejects.toThrow("setColorScheme is not available in Safari");
    // Things that are simply nothing to undo do not throw.
    await ext.unrouteAll();
    await ext.clearInitScripts();
  } finally {
    await ext.close();
  }
});

macOnly("a second page is a new tab, and a call for the first switches back to its window", async () => {
  const { launch, log } = await setup();
  const ext = await launch();
  try {
    const first = await ext.openPage("http://127.0.0.1:4000/one");
    const second = await ext.openPage("http://127.0.0.1:4000/two");
    expect(await first.evaluate("1")).toBe(1);
    expect(await second.evaluate("2")).toBe(2);
    expect((await ext.pages()).length).toBe(2);
    const calls = (await readFile(log, "utf8")).split("\n").filter((l) => l.includes("/window"));
    expect(calls.some((l) => l.startsWith("POST /session/S1/window/new"))).toBe(true);
    expect(calls.filter((l) => l.startsWith("POST /session/S1/window ")).map((l) => JSON.parse(l.slice("POST /session/S1/window ".length)).handle).slice(0, 3)).toEqual(["W2", "W1", "W2"]);
    await second.close();
    expect((await ext.pages()).length).toBe(1);
  } finally {
    await ext.close();
  }
});

macOnly("with nobody at the machine, a content script that does not appear stops the test with what to do", async () => {
  const { launch } = await setup();
  const ext = await launch();
  try {
    const page = await ext.openPage("http://127.0.0.1:4000/");
    await expect(page.waitForContentScript("#never", 300)).rejects.toThrow(/nobody is at the machine to allow the extension on http:\/\/127.0.0.1:4000\/[\s\S]*Develop > Allow Unsigned Extensions/);
  } finally {
    await ext.close();
  }
});

macOnly("with a person at the machine, the instructions are printed once and the wait goes on", async () => {
  const { launch } = await setup();
  const said: string[] = [];
  const ext = await launch({ attended: true, accessTimeoutMs: 1500, say: (t: string) => said.push(t) });
  try {
    const page = await ext.openPage("http://127.0.0.1:4000/");
    await expect(page.waitForContentScript("#never", 200)).rejects.toThrow("still did not appear after 2 seconds");
    expect(said.filter((t) => t.includes("Allow Unsigned Extensions")).length).toBe(1);
  } finally {
    await ext.close();
  }
});

test("Safari has no headless mode, and the test says so before starting anything", async () => {
  await expect(launchTestExtension({ browser: "safari", headless: true, outDir: "nowhere" })).rejects.toThrow("no headless mode");
});
