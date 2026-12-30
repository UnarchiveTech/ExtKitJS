import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateCrxjsProject } from "../src/migrate/extensionjs-migrate";

test("migrateCrxjsProject discovers manifest.chrome.json imported from vite.config and resolves Vite root", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-crxjs-variant-"));
  try {
    mkdirSync(join(dir, "src", "ext", "popup"), { recursive: true });
    mkdirSync(join(dir, "src", "ext", "sw"), { recursive: true });
    writeFileSync(join(dir, "src", "ext", "popup", "index.html"), "<!doctype html><html><body>hi</body></html>\n");
    writeFileSync(join(dir, "src", "ext", "sw", "index.js"), "console.log('bg');\n");
    writeFileSync(
      join(dir, "manifest.chrome.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Variant Ext",
        version: "1.0.0",
        permissions: ["storage"],
        action: { default_popup: "ext/popup/index.html" },
        background: { service_worker: "ext/sw/index.js", type: "module" },
      }, null, 2),
    );
    writeFileSync(
      join(dir, "vite.config.js"),
      [
        "import { defineConfig } from 'vite';",
        "import { resolve } from 'path';",
        "import { crx } from '@crxjs/vite-plugin';",
        "import manifest from './manifest.chrome.json';",
        "export default defineConfig({",
        "  plugins: [crx({ manifest })],",
        "  root: resolve(__dirname, 'src'),",
        "});",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "variant-ext", scripts: { build: "vite build" }, devDependencies: { "@crxjs/vite-plugin": "^2.0.0", vite: "^5.0.0" } }),
    );

    const res = await migrateCrxjsProject(dir, { dryRun: false });
    const cfg = readFileSync(join(dir, "extkit.config.ts"), "utf8");
    expect(cfg).toContain('"name": "Variant Ext"');
    expect(cfg).toContain('"storage"');
    expect(existsSync(join(dir, "entrypoints", "popup.html")) || existsSync(join(dir, "entrypoints", "popup", "index.html"))).toBe(true);
    expect(existsSync(join(dir, "entrypoints", "background.js")) || existsSync(join(dir, "entrypoints", "background.ts"))).toBe(true);
    expect(res.warnings.join("\n")).not.toContain("No manifest.json found");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
