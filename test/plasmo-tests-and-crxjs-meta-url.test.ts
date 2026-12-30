import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverPlasmoEntrypoints } from "../src/compat/plasmo";
import { migrateCrxjsProject } from "../src/migrate/extensionjs-migrate";

test("discoverPlasmoEntrypoints skips *.test.*, *.spec.*, *.stories.*, and *.d.ts files in contents/", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-plasmo-skip-tests-"));
  try {
    mkdirSync(join(dir, "src", "contents"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", dependencies: { plasmo: "0.90.0" } }));
    writeFileSync(
      join(dir, "src", "contents", "feature.ts"),
      'export const config = { matches: ["https://example.com/*"] };\nconsole.log("ok");\n',
    );
    writeFileSync(join(dir, "src", "contents", "feature.test.ts"), 'console.log("test");\n');
    writeFileSync(join(dir, "src", "contents", "feature.spec.tsx"), 'console.log("spec");\n');
    writeFileSync(join(dir, "src", "contents", "feature.stories.tsx"), 'console.log("story");\n');
    writeFileSync(join(dir, "src", "contents", "feature.d.ts"), "export {};\n");

    const eps = await discoverPlasmoEntrypoints(dir);
    expect(eps.map((e) => e.name)).toEqual(["feature"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrateCrxjsProject preserves import.meta.url when evaluating manifest.config.ts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-crx-meta-url-"));
  try {
    mkdirSync(join(dir, "src", "popup"), { recursive: true });
    writeFileSync(join(dir, "src", "popup", "index.html"), "<!doctype html><html><body>hi</body></html>\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "zonely", version: "2.3.4", devDependencies: { "@crxjs/vite-plugin": "^2.0.0", vite: "^5.0.0" } }),
    );
    writeFileSync(
      join(dir, "manifest.config.ts"),
      [
        "import { readFileSync } from 'node:fs';",
        "import { defineManifest } from '@crxjs/vite-plugin';",
        "const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));",
        "export default defineManifest({",
        "  manifest_version: 3,",
        "  name: 'MetaUrl Ext',",
        "  version,",
        "  action: { default_popup: 'src/popup/index.html' },",
        "});",
      ].join("\n"),
    );

    await migrateCrxjsProject(dir, { dryRun: false });
    const cfg = readFileSync(join(dir, "extkit.config.ts"), "utf8");
    expect(cfg).toContain('"name": "MetaUrl Ext"');
    expect(cfg).toContain('"version": "2.3.4"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
