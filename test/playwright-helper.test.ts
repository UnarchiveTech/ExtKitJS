import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import { runDoctor } from "../src/quality/doctor";
import { isBrandedChromePath } from "../src/browsers/browser";
import { launchPlaywrightExtension, type PlaywrightContextLike } from "../src/playwright";

/** Build with the source CLI, so these tests do not depend on a built dist/. */
const CLI = [process.execPath, join(import.meta.dir, "..", "src", "cli.ts")];

const roots: string[] = [];
afterAll(async () => {
  delete process.env.EXTKIT_CHROMIUM_BINARY;
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function fakeChrome(folder: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-pw-bin-"));
  roots.push(root);
  const exe = join(root, folder, "chrome");
  await mkdir(join(root, folder), { recursive: true });
  await writeFile(exe, "#!/bin/sh\n");
  await chmod(exe, 0o755);
  return exe;
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-pw-proj-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  return dir;
}

/** A stand-in for Playwright's `chromium` that records how it was called. */
function fakePlaywright(workerUrl = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/background.js") {
  const calls: Array<{ dir: string; options: { executablePath: string; headless: boolean; args: string[] } }> = [];
  const state = { closed: false, waited: false };
  const context: PlaywrightContextLike = {
    serviceWorkers: () => (state.waited ? [] : [{ url: () => workerUrl }]),
    waitForEvent: async () => ({ url: () => workerUrl }),
    close: async () => {
      state.closed = true;
    },
  };
  return {
    calls,
    state,
    chromium: {
      launchPersistentContext: async (dir: string, options: { executablePath: string; headless: boolean; args: string[] }) => {
        calls.push({ dir, options });
        return context;
      },
    },
  };
}

test("isBrandedChromePath tells Google Chrome from Chrome for Testing and Chromium", () => {
  expect(isBrandedChromePath("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")).toBe(true);
  expect(isBrandedChromePath("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")).toBe(true);
  expect(isBrandedChromePath("/x/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")).toBe(false);
  expect(isBrandedChromePath("/usr/bin/chromium")).toBe(false);
});

test("it builds, launches Chrome with the extension and returns the id from the worker's address", async () => {
  const dir = await project();
  const exe = await fakeChrome("chrome-for-testing");
  const pw = fakePlaywright();
  const ext = await launchPlaywrightExtension(pw.chromium, { rootDir: dir, binary: exe, extkitCommand: CLI });
  expect(ext.extensionId).toBe("abcdefghijklmnopabcdefghijklmnop");
  expect(ext.binary).toBe(exe);
  expect(existsSync(join(ext.outDir, "manifest.json"))).toBe(true);
  const call = pw.calls[0]!;
  expect(call.options.executablePath).toBe(exe);
  expect(call.options.headless).toBe(true);
  expect(call.options.args).toContain(`--load-extension=${ext.outDir}`);
  expect(call.options.args).toContain(`--disable-extensions-except=${ext.outDir}`);
  expect(existsSync(call.dir)).toBe(true);
  await ext.close();
  expect(pw.state.closed).toBe(true);
  expect(existsSync(call.dir)).toBe(false); // the throwaway profile is removed
});

test("headless and extra arguments are passed through", async () => {
  const dir = await project();
  const pw = fakePlaywright();
  const ext = await launchPlaywrightExtension(pw.chromium, { rootDir: dir, binary: await fakeChrome("chromium"), headless: false, args: ["--lang=de"], extkitCommand: CLI });
  expect(pw.calls[0]!.options.headless).toBe(false);
  expect(pw.calls[0]!.options.args).toContain("--lang=de");
  await ext.close();
});

test("Google Chrome is refused with a message, and no browser is started", async () => {
  const dir = await project();
  const pw = fakePlaywright();
  const branded = await fakeChrome("Google Chrome");
  await expect(launchPlaywrightExtension(pw.chromium, { rootDir: dir, binary: branded })).rejects.toThrow("install-browser chrome");
  expect(pw.calls).toEqual([]);
});

test("a path that does not exist is reported, not replaced by another Chrome", async () => {
  const dir = await project();
  const pw = fakePlaywright();
  await expect(launchPlaywrightExtension(pw.chromium, { rootDir: dir, binary: "/no/such/chrome" })).rejects.toThrow("not found");
  expect(pw.calls).toEqual([]);
});

test("if the browser fails to start, the profile folder is removed and the error is passed on", async () => {
  const dir = await project();
  let profile = "";
  const chromium = {
    launchPersistentContext: async (d: string): Promise<PlaywrightContextLike> => {
      profile = d;
      throw new Error("launch failed");
    },
  };
  await expect(launchPlaywrightExtension(chromium, { rootDir: dir, binary: await fakeChrome("chromium"), extkitCommand: CLI })).rejects.toThrow("launch failed");
  expect(existsSync(profile)).toBe(false);
});

test("doctor warns when Playwright is installed and the only Chrome is Google Chrome", async () => {
  const dir = await project();
  const pkgPath = join(dir, "package.json");
  const pkg = (await Bun.file(pkgPath).json()) as { devDependencies?: Record<string, string> };
  pkg.devDependencies = { ...pkg.devDependencies, "@playwright/test": "1.0.0" };
  await Bun.write(pkgPath, JSON.stringify(pkg, null, 2));
  const find = async () => (await runDoctor(dir)).checks.find((c) => c.name === "test-browser");

  process.env.EXTKIT_CHROMIUM_BINARY = await fakeChrome("Google Chrome");
  const warn = await find();
  expect(warn?.status).toBe("warn");
  expect(warn?.fix).toContain("install-browser chrome");

  process.env.EXTKIT_CHROMIUM_BINARY = await fakeChrome("chrome-for-testing");
  expect(await find()).toBeUndefined();
});

test("doctor says nothing about the test browser in a project without Playwright or Puppeteer", async () => {
  const dir = await project();
  process.env.EXTKIT_CHROMIUM_BINARY = await fakeChrome("Google Chrome");
  expect((await runDoctor(dir)).checks.find((c) => c.name === "test-browser")).toBeUndefined();
});

test("a failing build is reported with what extkit printed", async () => {
  const dir = await project();
  await rm(join(dir, "entrypoints"), { recursive: true, force: true });
  await Bun.write(join(dir, "extkit.config.ts"), "throw new Error('broken config on purpose');\n");
  const pw = fakePlaywright();
  await expect(launchPlaywrightExtension(pw.chromium, { rootDir: dir, binary: await fakeChrome("chromium"), extkitCommand: CLI })).rejects.toThrow("extkit build failed");
  expect(pw.calls).toEqual([]);
});

test("it runs on Node, which is how Playwright's own runner starts", async () => {
  const node = Bun.which("node");
  if (!node) return; // a machine without Node has nothing to check
  const work = await mkdtemp(join(tmpdir(), "extkit-pw-node-"));
  roots.push(work);
  const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, "..", "src", "playwright.ts")], target: "node", outdir: work });
  expect(bundle.success).toBe(true);
  const dir = await project();
  const exe = await fakeChrome("chrome-for-testing");
  await writeFile(
    join(work, "run.mjs"),
    `import { launchPlaywrightExtension } from "./playwright.js";
const calls = [];
const chromium = { launchPersistentContext: async (dir, options) => { calls.push(options.args.length); return { serviceWorkers: () => [{ url: () => "chrome-extension://nodeextid/background.js" }], waitForEvent: async () => { throw new Error("no wait"); }, close: async () => {} }; } };
const ext = await launchPlaywrightExtension(chromium, { rootDir: ${JSON.stringify(dir)}, binary: ${JSON.stringify(exe)}, extkitCommand: ${JSON.stringify(CLI)} });
console.log(JSON.stringify({ bun: typeof Bun, node: process.versions.node, id: ext.extensionId, out: ext.outDir, args: calls[0] }));
await ext.close();
`,
  );
  const proc = Bun.spawn([node, join(work, "run.mjs")], { stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(err).toBe("");
  expect(code).toBe(0);
  const result = JSON.parse(out.trim().split("\n").at(-1)!) as { bun: string; node: string; id: string; out: string; args: number };
  expect(result.bun).toBe("undefined"); // really Node, not Bun
  expect(result.id).toBe("nodeextid");
  expect(existsSync(join(result.out, "manifest.json"))).toBe(true);
  expect(result.args).toBeGreaterThanOrEqual(2);
}, 30_000);
