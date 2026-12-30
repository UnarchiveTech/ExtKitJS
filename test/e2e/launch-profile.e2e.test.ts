/**
 * Real-Chrome check that `launchTestExtension` starts every run from a profile of its own. Opt-in (`bun run test:e2e`).
 *
 * The profile that `extkit dev` keeps in the project is reused between runs, and Chrome then loaded the extension a second time about
 * a second and a half after the first run had started, which closed any page a test had opened right after launching.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const enabled = process.env.EXTKIT_E2E === "1";
const run = enabled && findBrowserExecutable("chrome") ? test : test.skip;
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

run("a page opened right after launch is still there after the browser has settled, run after run, and no profile is left behind", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-profile-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "profile-e2e", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "Profile probe", version: "0.1.0", description: "Probe" } }));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>Profile probe</title></head><body><p id="t">alive</p></body></html>\n`);
  const profilesBefore = (await readdir(tmpdir())).filter((n) => n.startsWith("extkit-test-profile-")).length;

  for (let n = 1; n <= 3; n++) {
    const ext = await launchTestExtension({ rootDir: root, browser: "chrome" });
    try {
      const page = await ext.openPage("popup");
      await page.evaluate(`window.__marker = "run-${n}"`);
      await Bun.sleep(3500); // a second load of the extension used to land at 1.5 seconds and close the page
      expect(await page.evaluate<string>("window.__marker + ':' + document.getElementById('t').textContent")).toBe(`run-${n}:alive`);
    } finally {
      await ext.close();
    }
  }
  expect(existsSync(join(root, ".extkit", "profile-chrome"))).toBe(false);
  await Bun.sleep(500);
  expect((await readdir(tmpdir())).filter((n) => n.startsWith("extkit-test-profile-")).length).toBe(profilesBefore);
}, 120_000);
