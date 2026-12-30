/**
 * Real-browser check of `ext.stopBackground()`: the background stops, its variables are gone, and the next call starts it again with the saved data intact.
 * Opt-in (`bun run test:e2e`).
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
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: stopBackground stops the background, and the next call starts it again`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-stopbg-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "stp", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({
        manifestVersion: 3,
        manifest: { name: "Stp", version: "0.1.0", description: "d", permissions: ["storage"], browser_specific_settings: { gecko: { id: "stp@test.dev", data_collection_permissions: { required: ["none"] } } } },
      }),
    );
    // A variable in memory (lost when the background stops), and a value in storage (kept); each start counts itself.
    await Bun.write(
      join(root, "entrypoints", "background.ts"),
      `const api = (globalThis as any).browser ?? (globalThis as any).chrome;
(globalThis as any).inMemory = "set in this run";
api.storage.local.get("starts").then((s: any) => api.storage.local.set({ starts: (s.starts ?? 0) + 1 }));
export default { main() {} };\n`,
    );
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      // The background may still be starting when the first call arrives.
      for (let i = 0; i < 50 && (await ext.serviceWorker.evaluate<string>("typeof inMemory")) !== "string"; i++) await Bun.sleep(100);
      expect(await ext.serviceWorker.evaluate<string>("typeof inMemory")).toBe("string");
      await ext.serviceWorker.evaluate(`(globalThis.browser ?? globalThis.chrome).storage.local.set({ saved: "kept" })`);
      const startsBefore = await ext.serviceWorker.evaluate<number>(`(globalThis.browser ?? globalThis.chrome).storage.local.get("starts").then((s) => s.starts)`);

      await ext.stopBackground();

      // The next call starts it again: a new run (counted again), with its variable set again, and the saved data still there.
      expect(await ext.serviceWorker.evaluate<string>(`(globalThis.browser ?? globalThis.chrome).storage.local.get("saved").then((s) => s.saved)`)).toBe("kept");
      await Bun.sleep(300);
      const startsAfter = await ext.serviceWorker.evaluate<number>(`(globalThis.browser ?? globalThis.chrome).storage.local.get("starts").then((s) => s.starts)`);
      expect(startsAfter).toBe(startsBefore + 1);
    } finally {
      await ext.close();
    }
  }, 120_000);
}
