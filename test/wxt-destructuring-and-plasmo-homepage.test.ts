import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPlasmoPackageManifest } from "../src/compat/plasmo";
import { extractManifestSource } from "../src/migrate/wxt-config-source";

test("extractManifestSource keeps top-level destructured bindings used by manifest()", () => {
  const src = [
    "import { defineConfig } from 'wxt';",
    "import pkg from './package.json';",
    "const { browser_specific_settings: browserSpecificSettings, ...shared } = pkg.manifest;",
    "export default defineConfig({",
    "  manifest: ({ browser }) => ({",
    "    ...shared,",
    "    ...(browser === 'firefox' ? { browser_specific_settings: browserSpecificSettings } : {}),",
    "  }),",
    "});",
  ].join("\n");

  const extracted = extractManifestSource(src, "wxt.config.ts");
  expect(extracted).toBeDefined();
  const preamble = extracted!.preamble.join("\n");
  expect(preamble).toContain("import pkg from './package.json'");
  expect(preamble).toContain("const { browser_specific_settings: browserSpecificSettings, ...shared } = pkg.manifest;");
});

test("readPlasmoPackageManifest forwards package.json homepage to homepage_url", () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-plasmo-homepage-"));
  try {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "my-ext",
        displayName: "My Ext",
        version: "1.0.0",
        homepage: "https://example.com/my-ext",
        dependencies: { plasmo: "0.90.0" },
      }),
    );
    const manifest = readPlasmoPackageManifest(dir);
    expect(manifest["homepage_url"]).toBe("https://example.com/my-ext");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
