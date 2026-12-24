/**
 * Real-Chrome check for `extkit smoke`. Opt-in (`bun run test:e2e`).
 *
 * A project with no content script must pass, a content script that excludes the "excluded" page must pass, and one
 * that matches every page must fail, because it runs where it should not.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, findBrowserExecutable, runSmokeCheck } from "../../src";

const exe = process.env.CHROME_PATH ?? findBrowserExecutable("chrome");
const run = process.env.EXTKIT_E2E === "1" && exe ? test : test.skip;
const roots: string[] = [];

async function project(content?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-smoke-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "smoke-app", version: "1.0.0" }));
  await Bun.write(join(root, "entrypoints/background.ts"), "import { defineBackground } from \"#imports\";\nexport default defineBackground(() => {});\n");
  if (content) await Bun.write(join(root, "entrypoints/c.content.ts"), content);
  return (await buildExtension(root, { browser: "chrome" })).outDir;
}

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

run("smoke passes for a project with no content script", async () => {
  expect((await runSmokeCheck(await project())).passed).toBe(true);
}, 60000);

run("smoke passes when the content script excludes the excluded page", async () => {
  const dir = await project(
    'import { defineContentScript } from "#imports";\nexport default defineContentScript({ matches: ["<all_urls>"], excludeMatches: ["*://*/excluded"], main() {} });\n',
  );
  expect((await runSmokeCheck(dir)).passed).toBe(true);
}, 60000);

run("smoke fails when the content script matches the excluded page", async () => {
  const dir = await project('import { defineContentScript } from "#imports";\nexport default defineContentScript({ matches: ["<all_urls>"], main() {} });\n');
  const res = await runSmokeCheck(dir);
  expect(res.passed).toBe(false);
  expect(res.fixture.actual.excludedNotInjected).toBe(false);
}, 60000);
