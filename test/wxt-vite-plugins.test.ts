import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateWxtProject, viteHookPluginNames } from "../src/migrate/wxt-migrate";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "extkit-wxt-vite-"));
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await writeFile(join(dir, "entrypoints", "background.ts"), "export default () => {};\n");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function warningsFor(config: string): Promise<string[]> {
  await writeFile(join(dir, "wxt.config.ts"), config);
  return (await migrateWxtProject(dir, { dryRun: true })).warnings;
}

const dropped = (warnings: string[]) => warnings.find((w) => w.startsWith("Vite plugins in wxt.config.ts that are not carried over"));

test("viteHookPluginNames: reads calls, wrapped plugins and bare names, in order, once each", () => {
  const text = `vite: () => ({ plugins: [
    a(), asWxtPlugin(b(__dirname)), c, asWxtPlugin(a()), fromVitePlugin(d({ x: [1, 2] })),
  ] })`;
  expect(viteHookPluginNames(text)).toEqual(["a", "b", "c", "d"]);
});

test("viteHookPluginNames: ignores comments and strings, arguments, and anything after the array", () => {
  const text = `plugins: [
    // oldPlugin(),
    /* alsoOld() */ real("not(aPlugin)", other),
    'quoted',
  ], other: [laterPlugin()]`;
  expect(viteHookPluginNames(text)).toEqual(["real"]);
});

test("viteHookPluginNames: no plugins array, or an empty one, gives nothing", () => {
  expect(viteHookPluginNames("export default {}")).toEqual([]);
  expect(viteHookPluginNames("plugins: []")).toEqual([]);
});

test("migrate names the custom Vite plugins it does not carry over", async () => {
  const warnings = await warningsFor(
    `export default { vite: () => ({ plugins: [asWxtPlugin(tailwindcss()), asWxtPlugin(inlineImagesPlugin(__dirname)), jsoncAsJsonPlugin] }) };\n`,
  );
  const w = dropped(warnings);
  expect(w).toContain("inlineImagesPlugin, jsoncAsJsonPlugin");
  expect(w).not.toContain("tailwindcss");
  expect(w).toContain("fromVitePlugin()");
  expect(w).toContain('bundler: "vite"');
  expect(w).toContain("larger");
});

test("migrate does not list plugins it already replaces, and stays quiet when nothing is lost", async () => {
  const warnings = await warningsFor(`export default { vite: () => ({ plugins: [tailwindcss(), svelte(), vue()] }) };\n`);
  expect(dropped(warnings)).toBeUndefined();
  // The older hint still appears.
  expect(warnings.some((w) => w.includes("custom `vite()` hook"))).toBe(true);
});

const PACKED = `export default { vite: () => ({ plugins: [packedLocalesPlugin(__dirname), customPlugin()] }) };\n`;

test("migrate does not report packedLocalesPlugin as lost when extkit is installed, because the new config adds it", async () => {
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "p", version: "1.0.0", devDependencies: { extkitjs: "^1.0.0" } }),
  );
  const warnings = await warningsFor(PACKED);
  const w = dropped(warnings);
  expect(w).toContain("customPlugin");
  expect(w).not.toContain("packedLocalesPlugin");
  expect(warnings.some((m) => m.startsWith("Large locale files found"))).toBe(false);
});

test("migrate does report packedLocalesPlugin as lost when extkit is not installed, because the new config cannot import it", async () => {
  const warnings = await warningsFor(PACKED);
  expect(dropped(warnings)).toContain("packedLocalesPlugin, customPlugin");
  expect(warnings.some((m) => m.startsWith("Large locale files found. Install extkitjs"))).toBe(true);
});

test("a config without a vite() hook gets neither warning", async () => {
  const warnings = await warningsFor(`export default { manifest: { name: "x" } };\n`);
  expect(dropped(warnings)).toBeUndefined();
  expect(warnings.some((w) => w.includes("custom `vite()` hook"))).toBe(false);
  expect(warnings.some((w) => w.startsWith("Large locale files found"))).toBe(false);
});
