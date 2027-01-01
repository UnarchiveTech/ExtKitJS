// `extkit test`: split out of cli.ts.
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { cpus } from "node:os";
import { defaultMax, findTestFiles, runTestFiles } from "../../testing/parallel-runner";
import type { CliContext } from "./context";

export async function runTest(ctx: CliContext): Promise<void> {
  const { browser, rawArgs } = ctx;
  const bunTestArgs: string[] = [];
  let testBrowser = browser;
  let testChromiumBinary: string | undefined;
  let testGeckoBinary: string | undefined;
  let testCwd = process.cwd();
  const rest = rawArgs.slice(1);
  // `--parallel` (and `--failed`, `--changed`, which imply it) runs the test files as separate `bun test` processes, as many at once as the machine can take. The words before
  // `--` are then files or folders, and the ones after it are options for every `bun test`.
  let parallel = false;
  let failedOnly = false;
  let skipUnchanged = false;
  let jobs: number | undefined;
  let browsersList: string[] | undefined;
  let retry: number | undefined;
  let fileTimeoutSeconds: number | undefined;
  let loadLimit: number | undefined;
  let label: string | undefined;
  const fingerprintInclude: string[] = [];
  const fingerprintEnv: string[] = [];
  const serial: string[] = [];
  const parallelFiles: string[] = [];
  let afterDash = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (afterDash) {
      bunTestArgs.push(arg);
    } else if (arg === "--") {
      afterDash = true;
    } else if (arg === "--parallel") {
      parallel = true;
    } else if (arg === "--failed") {
      parallel = failedOnly = true;
    } else if (arg === "--changed") {
      parallel = skipUnchanged = true;
    } else if (arg === "--jobs" && rest[i + 1]) {
      jobs = Number(rest[++i]);
    } else if (arg.startsWith("--jobs=")) {
      jobs = Number(arg.slice("--jobs=".length));
    } else if (arg === "--browsers" && rest[i + 1]) {
      browsersList = rest[++i]!.split(",").map((b) => b.trim()).filter(Boolean);
    } else if (arg.startsWith("--browsers=")) {
      browsersList = arg.slice("--browsers=".length).split(",").map((b) => b.trim()).filter(Boolean);
    } else if (arg === "--retry" && rest[i + 1]) {
      retry = Number(rest[++i]);
    } else if (arg.startsWith("--retry=")) {
      retry = Number(arg.slice("--retry=".length));
    } else if (arg === "--file-timeout" && rest[i + 1]) {
      fileTimeoutSeconds = Number(rest[++i]);
    } else if (arg.startsWith("--file-timeout=")) {
      fileTimeoutSeconds = Number(arg.slice("--file-timeout=".length));
    } else if (arg === "--load-limit" && rest[i + 1]) {
      loadLimit = Number(rest[++i]);
    } else if (arg.startsWith("--load-limit=")) {
      loadLimit = Number(arg.slice("--load-limit=".length));
    } else if (arg === "--label" && rest[i + 1]) {
      label = rest[++i];
    } else if (arg.startsWith("--label=")) {
      label = arg.slice("--label=".length);
    } else if (arg === "--fingerprint" && rest[i + 1]) {
      fingerprintInclude.push(rest[++i]!);
    } else if (arg.startsWith("--fingerprint=")) {
      fingerprintInclude.push(arg.slice("--fingerprint=".length));
    } else if (arg === "--fingerprint-env" && rest[i + 1]) {
      fingerprintEnv.push(rest[++i]!);
    } else if (arg.startsWith("--fingerprint-env=")) {
      fingerprintEnv.push(arg.slice("--fingerprint-env=".length));
    } else if (arg === "--serial" && rest[i + 1]) {
      serial.push(rest[++i]!);
    } else if (arg.startsWith("--serial=")) {
      serial.push(arg.slice("--serial=".length));
    } else if ((arg === "--browser" || arg === "-b") && rest[i + 1]) {
      testBrowser = rest[++i] as typeof browser;
    } else if (arg.startsWith("--browser=")) {
      testBrowser = arg.slice("--browser=".length) as typeof browser;
    } else if (arg === "--chromium-binary" && rest[i + 1]) {
      testChromiumBinary = rest[++i];
    } else if (arg.startsWith("--chromium-binary=")) {
      testChromiumBinary = arg.slice("--chromium-binary=".length);
    } else if (arg === "--gecko-binary" && rest[i + 1]) {
      testGeckoBinary = rest[++i];
    } else if (arg.startsWith("--gecko-binary=")) {
      testGeckoBinary = arg.slice("--gecko-binary=".length);
    } else if (!arg.startsWith("-") && i === 0 && existsSync(resolve(arg)) && statSync(resolve(arg)).isDirectory()) {
      testCwd = resolve(arg);
    } else if (!arg.startsWith("-") && (parallel || rest.some((a) => a === "--parallel" || a === "--failed" || a === "--changed"))) {
      parallelFiles.push(arg);
    } else {
      bunTestArgs.push(arg);
    }
  }
  const env = {
    EXTKIT_ROOT_DIR: testCwd,
    ...(testBrowser ? { EXTKIT_TEST_BROWSER: testBrowser } : {}),
    ...(testChromiumBinary ? { EXTKIT_CHROMIUM_BINARY: resolve(testChromiumBinary) } : {}),
    ...(testGeckoBinary ? { EXTKIT_GECKO_BINARY: resolve(testGeckoBinary) } : {}),
  };
  if (parallel) {
    if (jobs !== undefined && !(Number.isInteger(jobs) && jobs > 0)) throw new Error("--jobs takes a whole number of at least 1.");
    if (fileTimeoutSeconds !== undefined && !(fileTimeoutSeconds >= 0)) throw new Error("--file-timeout takes a number of seconds (0 for no limit).");
    if (loadLimit !== undefined && !(loadLimit >= 0)) throw new Error("--load-limit takes a number, the load per CPU to stay under (0 turns the check off).");
    if (retry !== undefined && !(Number.isInteger(retry) && retry >= 0)) throw new Error("--retry takes a whole number, 0 or more.");
    // Words that are a file or a folder are used as they are; a glob or a part of a path picks from the test files of the project.
    const all = await findTestFiles(testCwd);
    let files = all;
    if (parallelFiles.length > 0) {
      const chosen = new Set<string>();
      for (const word of parallelFiles) {
        const path = word.replace(/^\.\//, "").replaceAll("\\", "/");
        const matches = all.filter((file) => file === path || file.startsWith(path.replace(/\/$/, "") + "/") || (/[*?{]/.test(path) ? new Bun.Glob(path).match(file) : file.includes(path)));
        if (matches.length === 0) throw new Error(`No test file matches "${word}".`);
        for (const m of matches) chosen.add(m);
      }
      files = all.filter((file) => chosen.has(file));
    }
    if (files.length === 0) throw new Error(`No test file in ${testCwd}.`);
    const result = await runTestFiles({ root: testCwd, files, extra: bunTestArgs, max: jobs ?? defaultMax(cpus().length || 1), serial, failed: failedOnly, skipUnchanged, browsers: browsersList, retry, fileTimeoutMs: fileTimeoutSeconds === undefined ? undefined : fileTimeoutSeconds * 1000, loadLimit, label, fingerprintInclude, fingerprintEnv, env });
    process.exit(result.code);
  }
  const testGlob = new Bun.Glob("**/*.{test,spec}.{ts,tsx,js,jsx,mts,mjs}");
  let hasTestFile = false;
  for await (const rel of testGlob.scan({ cwd: testCwd, onlyFiles: true })) {
    if (!rel.includes("node_modules") && !rel.startsWith("dist/") && !rel.startsWith(".extension/")) {
      hasTestFile = true;
      break;
    }
  }
  if (!hasTestFile) {
    // A starter test is written only inside an extension project: not into an empty folder, and not into the wrong one
    // after a mistyped folder name.
    if (!existsSync(join(testCwd, "entrypoints")) && !existsSync(join(testCwd, "package.json"))) {
      console.error(`No extension project in ${testCwd} (no entrypoints/ folder and no package.json), so no starter test was written. Run this inside the project, or pass its folder.`);
      process.exit(2);
    }
    const scaffoldPath = join(testCwd, "test", "extension.test.ts");
    await mkdir(join(testCwd, "test"), { recursive: true });
    await Bun.write(
      scaffoldPath,
      `import { expect, test } from "bun:test";
import { launchTestExtension } from "extkitjs";

test("extension boots and service worker evaluates", async () => {
  const ext = await launchTestExtension();
  try {
  const page = await ext.openPage("about:blank");
  const title = await page.evaluate(() => document.title);
  expect(typeof title).toBe("string");
  const hasRuntime = await ext.serviceWorker.evaluate(() => typeof chrome !== "undefined" || typeof browser !== "undefined");
  expect(hasRuntime).toBe(true);
  await page.close();
  } finally {
  await ext.close();
  }
});
`,
    );
    console.log(`[extkit test] Scaffolded starter E2E test -> ${scaffoldPath}`);
  }
  const proc = Bun.spawn([process.execPath, "test", ...bunTestArgs], {
    cwd: testCwd,
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, ...env },
  });
  process.exit(await proc.exited);
}
