/**
 * Real-browser check of `pierce: true` on a page target: elements inside a closed shadow root can be found, read and really clicked in Chrome and Firefox.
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

// A closed root made after a short wait, and a nested one inside it, as a content script's UI is.
const PAGE = `<!doctype html><title>w</title><body style="margin:0"><p id="plain">outside</p><div id="host"></div><div id="log">none</div>
<script>
setTimeout(() => {
  const root = document.getElementById("host").attachShadow({ mode: "closed" });
  root.innerHTML = '<button title="Fill" style="width:120px;height:40px">Fill form</button><div id="inner"></div>';
  root.querySelector("button").addEventListener("click", (e) => { document.getElementById("log").textContent = "clicked trusted=" + e.isTrusted; });
  const nested = root.getElementById("inner").attachShadow({ mode: "closed" });
  nested.innerHTML = '<span class="deep">deep text</span>';
}, 400);
</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: pierce reaches a closed shadow root: waitFor, text, boundingBox and a real click`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-pierce-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "prc", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Prc", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "prc@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      // Without pierce the closed root is out of reach.
      await Bun.sleep(700);
      expect(await page.count('button[title="Fill"]')).toBe(0);

      expect(await page.count({ css: 'button[title="Fill"]', pierce: true })).toBe(1);
      await page.waitFor({ role: "button", name: "Fill", pierce: true });
      expect(await page.text({ role: "button", name: "Fill", pierce: true })).toBe("Fill form");
      expect(await page.text({ css: ".deep", pierce: true })).toBe("deep text"); // a root inside a root
      const box = await page.boundingBox({ role: "button", name: "Fill", pierce: true });
      expect(box.width).toBe(120);
      expect(box.height).toBe(40);

      await page.click({ role: "button", name: "Fill", pierce: true }, { real: true });
      expect(await page.text("#log")).toBe("clicked trusted=true");

      await expect(page.click({ css: "button.missing", pierce: true }, { timeoutMs: 600 })).rejects.toThrow("No visible element matched");
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}
