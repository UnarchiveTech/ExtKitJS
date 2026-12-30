import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";
import { migrateWxtProject, readWxtConfigFallback } from "../src/migrate/wxt-migrate";

test("migrateWxtProject writes entrypointsDir (relative to srcDir) and publicDir into extkit.config.ts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-wxt-migrate-dirs-"));
  try {
    mkdirSync(join(dir, "src", "extension", "entrypoints"), { recursive: true });
    writeFileSync(
      join(dir, "wxt.config.ts"),
      [
        "import broken from 'nonexistent-vite-plugin-for-test';",
        "export default defineConfig({",
        "  srcDir: 'src',",
        "  entrypointsDir: 'extension/entrypoints',",
        "  publicDir: 'src/extension/public',",
        "  vite: () => ({ plugins: [broken()] }),",
        "});",
      ].join("\n"),
    );

    await migrateWxtProject(dir, { dryRun: false });
    const cfg = readFileSync(join(dir, "extkit.config.ts"), "utf8");
    expect(cfg).toContain('"entrypointsDir": "src/extension/entrypoints"');
    expect(cfg).toContain('"publicDir": "src/extension/public"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readWxtConfigFallback extracts entrypointsDir (relative to srcDir) and publicDir when eval fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-wxt-dirs-"));
  try {
    writeFileSync(
      join(dir, "wxt.config.ts"),
      [
        "import broken from 'nonexistent-vite-plugin-for-test';",
        "export default defineConfig({",
        "  srcDir: 'src',",
        "  entrypointsDir: 'extension/entrypoints',",
        "  publicDir: 'src/extension/public',",
        "  vite: () => ({ plugins: [broken()] }),",
        "});",
      ].join("\n"),
    );

    const cfg = await readWxtConfigFallback(dir);
    expect(cfg?.srcDir).toBe("src");
    expect(cfg?.entrypointsDir).toBe("src/extension/entrypoints");
    expect(cfg?.publicDir).toBe("src/extension/public");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build shims createI18n export from @wxt-dev/i18n", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-create-i18n-"));
  try {
    mkdirSync(join(dir, "entrypoints", "popup"), { recursive: true });
    writeFileSync(
      join(dir, "entrypoints", "popup", "main.ts"),
      'import { createI18n } from "@wxt-dev/i18n";\nconst t = createI18n();\nconsole.log(typeof t.t);\n',
    );
    writeFileSync(
      join(dir, "entrypoints", "popup", "index.html"),
      '<!doctype html><html><head><title>t</title></head><body><script type="module" src="./main.ts"></script></body></html>\n',
    );
    writeFileSync(
      join(dir, "extkit.config.ts"),
      'export default { manifest: { name: "create-i18n", version: "1.0.0", description: "test" } };\n',
    );

    const res = await buildExtension(dir);
    expect(res.outputs.some((o) => o.endsWith(".js"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
