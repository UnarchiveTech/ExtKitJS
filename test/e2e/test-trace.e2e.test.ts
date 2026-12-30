/**
 * Real-browser check of failure traces from `launchTestExtension`, in Chrome and in Firefox: what a page logged and requested, its screenshot and HTML,
 * saved when a test fails. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const e2e = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: a failed test leaves a trace with the page's console, failed requests, screenshot and HTML`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "extkit-e2e-trace-"));
      roots.push(root);
      await Bun.write(join(root, "package.json"), JSON.stringify({ name: "tr", version: "1.0.0", private: true }));
      await Bun.write(
        join(root, "extkit.config.jsonc"),
        JSON.stringify({ manifestVersion: 3, manifest: { name: "Tr", version: "0.1.0", description: "d", permissions: ["storage"], browser_specific_settings: { gecko: { id: "tr@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
      );
      await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
      await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>traced page</title><body><p id="p">traced page body</p><script type="module" src="./main.ts"></script></body>\n`);
      await Bun.write(
        join(root, "entrypoints", "popup", "main.ts"),
        `console.error("boom-error at load");
console.warn("careful-warning");
setTimeout(() => { throw new Error("uncaught-in-popup"); }, 0);
fetch("http://127.0.0.1:1/refused.json").catch(() => {});
`,
      );
      const traces = join(root, "traces");
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true, trace: { dir: traces } });
      try {
        const page = await ext.openPage("popup");
        await page.waitFor({ text: "traced page body" });
        await Bun.sleep(500); // the page's own error and request happen just after it loads

        // The helper page that ext.storage runs in is not a page of the test: with a trace on it must still open, and it is not in the trace.
        await ext.storage.set({ k: "v" });
        expect((await ext.storage.get("k")).k).toBe("v");

        let message = "";
        await ext.withTrace("popup shows the total", async () => {
          throw new Error("expected 3, got 2");
        }).catch((err: Error) => void (message = err.message));
        expect(message).toContain("expected 3, got 2");
        expect(message).toContain("Trace saved in");

        const folders = await readdir(traces);
        expect(folders).toHaveLength(1);
        expect(folders[0]).toContain("popup-shows-the-total");
        const folder = join(traces, folders[0]!);
        const report = await readFile(join(folder, "report.md"), "utf8");
        expect(report).toContain("expected 3, got 2");
        expect(report).toContain("boom-error at load"); // logged while the page loaded
        expect(report).toContain("uncaught-in-popup");
        expect(report).toContain("careful-warning");
        expect(report).toContain("127.0.0.1:1/refused.json"); // the request that failed
        const png = new Uint8Array(await readFile(join(folder, "page-1.png")));
        expect(Array.from(png.slice(1, 4))).toEqual([0x50, 0x4e, 0x47]);
        expect(await readFile(join(folder, "page-1.html"), "utf8")).toContain("traced page body");
        const net = JSON.parse(await readFile(join(folder, "network.json"), "utf8")) as Array<{ url: string; failure?: string }>;
        expect(net.some((n) => n.url.includes("refused.json") && n.failure)).toBe(true);

        // saveTrace on its own, any time.
        const second = await ext.saveTrace("by hand");
        expect((await readdir(second)).sort()).toEqual(["console.json", "network.json", "page-1.html", "page-1.png", "report.md", "trace.json"]); // one page: the helper page is not in it
        await page.close();
      } finally {
        await ext.close();
      }
      // Whatever was added to the build for the trace is gone again.
      const built = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: ext.outDir }));
      expect(built.filter((f) => f.includes("extkit-trace"))).toEqual([]);
      expect(await Bun.file(join(ext.outDir, "popup", "index.html")).text()).not.toContain("extkit-trace");
    },
    90_000,
  );
}
