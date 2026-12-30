// `outDir` on the Playwright and Puppeteer helpers: load a folder that is already built instead of building the project.
import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchPlaywrightExtension } from "../src/playwright";
import { builtOrBuild } from "../src/util/chrome-launch";
import { assertBun } from "../src/util/require-bun";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "extkit-prebuilt-"));
  dirs.push(d);
  return d;
};

test("a prebuilt folder is used as it is (relative to the project), and one without a manifest is refused with the fix", async () => {
  const root = await temp();
  await Bun.write(join(root, ".output/chrome-mv3/manifest.json"), "{}");
  // The command would fail if it ran: it is not used.
  expect(await builtOrBuild("chrome", root, ["false"], ".output/chrome-mv3")).toBe(join(root, ".output/chrome-mv3"));
  expect(await builtOrBuild("chrome", root, ["false"], join(root, ".output/chrome-mv3"))).toBe(join(root, ".output/chrome-mv3"));
  await expect(builtOrBuild("chrome", root, ["false"], "nope")).rejects.toThrow("has no manifest.json");
  await expect(builtOrBuild("chrome", root, ["false"], "nope")).rejects.toThrow("extkit build -b chrome");
  await expect(builtOrBuild("chrome", root, ["false"])).rejects.toThrow("extkit build failed"); // without outDir the build runs
});

test("launchPlaywrightExtension with outDir loads that folder and never builds", async () => {
  const root = await temp();
  const out = join(root, "built");
  await Bun.write(join(out, "manifest.json"), "{}");
  const binary = join(root, "chromium-test");
  await Bun.write(binary, "#!/bin/sh\n");
  await chmod(binary, 0o755);
  const launched: Array<{ args: string[] }> = [];
  const worker = { url: () => "chrome-extension://abcdefghijklmnopabcdefghijklmnop/background.js" };
  const chromium = {
    launchPersistentContext: async (_dir: string, options: { executablePath: string; headless: boolean; args: string[] }) => {
      launched.push(options);
      return { serviceWorkers: () => [worker], waitForEvent: async () => worker, close: async () => {} };
    },
  };
  const ext = await launchPlaywrightExtension(chromium, { rootDir: root, outDir: "built", binary, extkitCommand: ["false"] });
  expect(ext.outDir).toBe(out);
  expect(ext.extensionId).toBe("abcdefghijklmnopabcdefghijklmnop");
  expect(launched[0]!.args).toContain(`--load-extension=${out}`);
  await ext.close();
});

test("a function that needs Bun explains itself when the process is not Bun", () => {
  expect(() => assertBun("x")).not.toThrow();
  expect(() => assertBun("createExtensionTestContext", {})).toThrow("extkitjs/playwright");
});
