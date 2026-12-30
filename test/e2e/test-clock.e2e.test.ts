/**
 * Real-browser check of `ext.installClock` and `page.clock` in Chrome and in Firefox: Date, timers and performance.now follow a time the test moves, on an
 * extension page and on a web page. Opt-in (`bun run test:e2e`).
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

// A countdown a minute long, started by the page itself.
const PAGE_SCRIPT = `
const out = document.getElementById("out")!;
const started = Date.now();
setTimeout(() => { out.textContent = "done after " + (Date.now() - started); }, 60_000);
`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: installClock makes a minute pass at once, on an extension page and on a web page`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "extkit-e2e-clock-"));
      roots.push(root);
      await Bun.write(join(root, "package.json"), JSON.stringify({ name: "clk", version: "1.0.0", private: true }));
      await Bun.write(
        join(root, "extkit.config.jsonc"),
        JSON.stringify({ manifestVersion: 3, manifest: { name: "Clk", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "clk@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
      );
      await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
      await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>p</title></head><body><p id="out">waiting</p><script type="module" src="./main.ts"></script></body></html>\n`);
      await Bun.write(join(root, "entrypoints", "popup", "main.ts"), PAGE_SCRIPT);
      const server = Bun.serve({
        port: 0,
        fetch: () =>
          new Response(`<!doctype html><title>w</title><p id="out">waiting</p><script>const s = Date.now(); setTimeout(() => { document.getElementById("out").textContent = "done after " + (Date.now() - s); }, 60000);</script>`, { headers: { "content-type": "text/html" } }),
      });
      const START = Date.UTC(2026, 0, 1);
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
      try {
        await ext.installClock({ now: START, run: false });

        const popup = await ext.openPage("popup");
        await popup.waitFor("#out");
        expect(await popup.text("#out")).toBe("waiting");
        expect(await popup.clock.now()).toBe(START);
        expect(await popup.evaluate<string>(`new Date().toISOString()`)).toBe("2026-01-01T00:00:00.000Z");
        expect(await popup.clock.pending()).toBe(1);
        await popup.clock.tick(59_999);
        expect(await popup.text("#out")).toBe("waiting");
        await popup.clock.tick(1);
        expect(await popup.text("#out")).toBe("done after 60000");
        expect(await popup.clock.now()).toBe(START + 60_000);

        const web = await ext.openPage(`http://127.0.0.1:${server.port}/`);
        await web.waitFor("#out");
        await web.clock.tick(60_000);
        expect(await web.text("#out")).toBe("done after 60000");

        // A page opened without a clock says so; a page opened after clearInitScripts has none.
        await ext.clearInitScripts();
        const plain = await ext.openPage("popup");
        await expect(plain.clock.tick(1)).rejects.toThrow("no fake clock");
      } finally {
        server.stop(true);
        await ext.close();
      }
    },
    120_000,
  );
}
