/**
 * Real-browser check of `ext.addInitScript` in Chrome and in Firefox: a script that runs before the page's own, on an extension page and on a web page.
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

// What the page's own script saw on its first line, and the time it got from Date.now().
const PAGE_SCRIPT = `document.getElementById("seen")!.textContent = String((window as any).__init) + "|" + Date.now();\n`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: a script added with addInitScript runs before the page's own, on extension pages and on web pages`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "extkit-e2e-init-"));
      roots.push(root);
      await Bun.write(join(root, "package.json"), JSON.stringify({ name: "ini", version: "1.0.0", private: true }));
      await Bun.write(
        join(root, "extkit.config.jsonc"),
        JSON.stringify({ manifestVersion: 3, manifest: { name: "Ini", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "ini@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
      );
      await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
      await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>p</title></head><body><p id="seen">not run</p><script type="module" src="./main.ts"></script></body></html>\n`);
      await Bun.write(join(root, "entrypoints", "popup", "main.ts"), PAGE_SCRIPT);
      const server = Bun.serve({
        port: 0,
        fetch: () =>
          new Response(`<!doctype html><title>w</title><p id="seen">not run</p><script>document.getElementById("seen").textContent = String(window.__init) + "|" + Date.now();</script>`, { headers: { "content-type": "text/html" } }),
      });
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
      try {
        // Nothing added yet: the page sees nothing.
        const before = await ext.openPage("popup");
        await before.waitFor("#seen");
        expect(await before.text("#seen")).toStartWith("undefined|");
        await before.close();

        await ext.addInitScript((id: string, now: number) => {
          (window as unknown as { __init: string }).__init = id;
          Date.now = () => now;
        }, "run-7", 424242);

        const popup = await ext.openPage("popup");
        await popup.waitFor("#seen");
        expect(await popup.text("#seen")).toBe("run-7|424242");

        const web = await ext.openPage(`http://127.0.0.1:${server.port}/`);
        await web.waitFor("#seen");
        expect(await web.text("#seen")).toBe("run-7|424242");

        // A string works too, and a second script runs after the first.
        await ext.addInitScript(`window.__init = window.__init + "+more";`);
        const again = await ext.openPage("popup");
        await again.waitFor("#seen");
        expect(await again.text("#seen")).toBe("run-7+more|424242");

        // Cleared: new pages are as before; the pages already open are not touched.
        await ext.clearInitScripts();
        const clean = await ext.openPage("popup");
        await clean.waitFor("#seen");
        expect(await clean.text("#seen")).toStartWith("undefined|");
        expect(await popup.text("#seen")).toBe("run-7|424242");
        for (const p of [popup, web, again, clean]) await p.close();
      } finally {
        await ext.close();
        server.stop(true);
      }
      // Firefox: what was added to the build's pages is gone again.
      expect(await Bun.file(join(ext.outDir, "popup", "index.html")).text()).not.toContain("extkit-init");
      expect(await Bun.file(join(ext.outDir, "extkit-init.js")).exists()).toBe(false);
    },
    90_000,
  );
}
