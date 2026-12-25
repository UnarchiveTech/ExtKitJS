import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { BROWSER_ENV_USE, detectBrowserEnvBranching } from "../src/build/util";

test("any use of import.meta.env that can differ per browser counts, the plain members do not", () => {
  expect(BROWSER_ENV_USE.test("import.meta.env.BROWSER")).toBe(true);
  expect(BROWSER_ENV_USE.test("const { BROWSER } = import.meta.env;")).toBe(true);
  expect(BROWSER_ENV_USE.test('import.meta.env["BROWSER"]')).toBe(true);
  expect(BROWSER_ENV_USE.test("import.meta.env.MODE")).toBe(false);
  expect(BROWSER_ENV_USE.test("import.meta.env.DEV && x")).toBe(false);
});

test("the whole project is scanned, so a helper outside srcDir is found", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-envscan-"));
  try {
    await Bun.write(join(dir, "src/a.ts"), "export const a = 1;");
    await Bun.write(join(dir, "shared/b.ts"), "export const b = import.meta.env.BROWSER;");
    expect(await detectBrowserEnvBranching(join(dir, "src"))).toBe(false);
    expect(await detectBrowserEnvBranching(dir)).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("import.meta.env used as an object is replaced in the build", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-envobj-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "e", version: "1.0.0" }));
    await Bun.write(
      join(dir, "entrypoints/background.ts"),
      `const { BROWSER } = import.meta.env;\nconst all = import.meta.env;\nconsole.log(BROWSER, all);\nexport default { main() {} };\n`,
    );
    const built = await buildExtension(dir, { browser: "firefox", manifestVersion: 3 });
    const files = (await readdir(built.outDir)).filter((f) => f.endsWith(".js"));
    for (const f of files) {
      const text = await Bun.file(join(built.outDir, f)).text();
      expect(text).not.toContain("import.meta.env");
    }
    const bg = await Bun.file(join(built.outDir, "background.js")).text();
    expect(bg).toContain("firefox");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a classic background that reads import.meta stays classic", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-bgmeta-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "m", version: "1.0.0" }));
    await Bun.write(join(dir, "entrypoints/background.ts"), `console.log(import.meta.url, import.meta.env.MODE);\nexport default { main() {} };\n`);
    const built = await buildExtension(dir, { browser: "chrome", manifestVersion: 3 });
    expect(built.background ?? "").not.toContain("module");
    const manifest = (await Bun.file(built.manifestPath).json()) as { background?: { type?: string } };
    expect(manifest.background?.type).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
