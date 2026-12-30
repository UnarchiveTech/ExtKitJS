/**
 * Real-browser check of `ext.clipboard` in Chrome and Firefox. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const e2e = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: ext.clipboard writes and reads text`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-clip-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "clp", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Clp", version: "0.1.0", description: "d", permissions: ["clipboardRead", "clipboardWrite"], browser_specific_settings: { gecko: { id: "clp@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      await ext.clipboard.write("copied by the test");
      expect(await ext.clipboard.read()).toBe("copied by the test");
      await ext.clipboard.write("second\nline");
      expect(await ext.clipboard.read()).toBe("second\nline");
    } finally {
      await ext.close();
    }
  }, 120_000);
}
