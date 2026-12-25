// A dev build for Chromium registers its content scripts at run time, so saving one needs no extension reload (a reload
// closes every open extension page). Everything else keeps them in the manifest.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { createDevReloadSnippet } from "../src/dev/snippets";

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function project(contentOptions = ""): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-dev-registration-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "r", version: "1.0.0", description: "d" }));
  await Bun.write(join(dir, "entrypoints/background.ts"), "console.log('bg');\n");
  await Bun.write(
    join(dir, "entrypoints/page.content.ts"),
    `export default defineContentScript({ matches: ["https://a.test/*"], excludeMatches: ["https://a.test/x/*"], allFrames: true, runAt: "document_start", ${contentOptions} main() {} });\n`,
  );
  return dir;
}

const manifestAt = async (r: { manifestPath: string }) => JSON.parse(await Bun.file(r.manifestPath).text()) as Record<string, any>;
const listAt = async (r: { outDir: string }) => Bun.file(join(r.outDir, "extkit-content-scripts.json")).json().catch(() => undefined);

test("a Chromium dev build lists its content scripts in a file instead of the manifest", async () => {
  const r = await buildExtension(await project(), { browser: "chrome", devReloadPort: 5173 });
  const manifest = await manifestAt(r);
  expect(manifest.content_scripts).toBeUndefined();
  expect(manifest.permissions).toContain("scripting");
  expect(manifest.host_permissions).toContain("https://a.test/*");
  expect(await listAt(r)).toEqual([
    {
      id: "extkit-dev-page",
      js: ["content-scripts/page.js"],
      matches: ["https://a.test/*"],
      excludeMatches: ["https://a.test/x/*"],
      allFrames: true,
      runAt: "document_start",
    },
  ]);
});

test("a production build, and a Firefox dev build, keep the content scripts in the manifest", async () => {
  const prod = await buildExtension(await project(), { browser: "chrome" });
  expect((await manifestAt(prod)).content_scripts).toHaveLength(1);
  expect(await listAt(prod)).toBeUndefined();
  const firefox = await buildExtension(await project(), { browser: "firefox", devReloadPort: 5173 });
  expect((await manifestAt(firefox)).content_scripts).toHaveLength(1);
  expect(await listAt(firefox)).toBeUndefined();
});

test("a content script the registration API cannot express stays in the manifest", async () => {
  const r = await buildExtension(await project(`includeGlobs: ["*foo*"],`), { browser: "chrome", devReloadPort: 5173 });
  expect((await manifestAt(r)).content_scripts).toHaveLength(1);
  expect(await listAt(r)).toBeUndefined();
});

test("the dev client registers the list at start and again with each content save, and never reloads for it", () => {
  const code = createDevReloadSnippet(5173);
  expect(code).toContain("extkit-content-scripts.json");
  expect(code).toContain("registerContentScripts");
  expect(code).toContain("msg.registrations");
  expect(() => new Function(code.replace(/^\s*\/\/.*$/gm, ""))).not.toThrow();
});
