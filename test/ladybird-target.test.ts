import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { systemBrowserCandidates } from "../src/browsers/browser";
import { launchTestExtension } from "../src/testing/runner";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-ladybird-"));
  dirs.push(dir);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await Bun.write(join(dir, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(dir, "entrypoints", "popup.html"), `<!doctype html><title>p</title>`);
  await Bun.write(join(dir, "entrypoints", "side.content.ts"), `export default { matches: ["https://example.com/*"], main() {} };\n`);
  await Bun.write(join(dir, "extkit.config.jsonc"), JSON.stringify({ manifest: { name: "Lady", version: "1.0.0", description: "x" } }));
  return dir;
}

test("a Ladybird build is the Firefox-style build: background scripts and a gecko id, in its own folder", async () => {
  const dir = await project();
  const build = await buildExtension(dir, { browser: "ladybird", manifestVersion: 3 });
  expect(build.outDir).toContain("ladybird-mv3");
  const manifest = (await Bun.file(join(build.outDir, "manifest.json")).json()) as Record<string, any>;
  expect(manifest.background.scripts).toBeArray();
  expect(manifest.background.service_worker).toBeUndefined();
  expect(manifest.browser_specific_settings.gecko.id).toBeString();
});

test("Ladybird is looked for where it installs itself", () => {
  expect(systemBrowserCandidates("ladybird", "darwin")).toEqual(["/Applications/Ladybird.app/Contents/MacOS/ladybird"]);
  expect(systemBrowserCandidates("ladybird", "linux")).toEqual(["ladybird"]);
  expect(systemBrowserCandidates("ladybird", "win32")).toEqual([]);
});

test("test and smoke runs say clearly that Ladybird cannot be driven yet", async () => {
  await expect(launchTestExtension({ browser: "ladybird" })).rejects.toThrow("cannot drive it yet");
});
