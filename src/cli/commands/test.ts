// `extkit test`: split out of cli.ts.
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import type { CliContext } from "./context";

export async function runTest(ctx: CliContext): Promise<void> {
  const { browser, rawArgs } = ctx;
  const bunTestArgs: string[] = [];
  let testBrowser = browser;
  let testChromiumBinary: string | undefined;
  let testGeckoBinary: string | undefined;
  let testCwd = process.cwd();
  const rest = rawArgs.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if ((arg === "--browser" || arg === "-b") && rest[i + 1]) {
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
    } else {
      bunTestArgs.push(arg);
    }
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
    env: {
      ...process.env,
      EXTKIT_ROOT_DIR: testCwd,
      ...(testBrowser ? { EXTKIT_TEST_BROWSER: testBrowser } : {}),
      ...(testChromiumBinary ? { EXTKIT_CHROMIUM_BINARY: resolve(testChromiumBinary) } : {}),
      ...(testGeckoBinary ? { EXTKIT_GECKO_BINARY: resolve(testGeckoBinary) } : {}),
    },
  });
  process.exit(await proc.exited);
}
