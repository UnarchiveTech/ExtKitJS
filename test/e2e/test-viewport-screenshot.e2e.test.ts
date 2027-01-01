/**
 * Real-browser check of `page.setViewportSize` and `page.screenshot` from `launchTestExtension`, in Chrome and in Firefox. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const e2e = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

/** Width and height from the header of a PNG. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(Array.from(png.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: the viewport can be resized on an open page, and a screenshot is a PNG of the page`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "extkit-e2e-shot-"));
      roots.push(root);
      await Bun.write(join(root, "package.json"), JSON.stringify({ name: "shot", version: "1.0.0", private: true }));
      await Bun.write(
        join(root, "extkit.config.jsonc"),
        JSON.stringify({ manifestVersion: 3, manifest: { name: "Shot", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "shot@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
      );
      await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
      await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><body style="margin:0"><div style="height:1500px;background:linear-gradient(red,blue)">tall</div></body></html>\n`);
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
      try {
        const page = await ext.openPage("popup");
        await page.setViewportSize(520, 300);
        expect(await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)).toBe("520x300");
        // Below about 500 pixels wide a Firefox window cannot go, so the size is put on the element that shows the page; either way the page reports it.
        await page.setViewportSize(360, 640);
        expect(await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)).toBe("360x640");
        await page.setViewportSize(320, 480);
        expect(await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)).toBe("320x480");
        await page.setViewportSize(640, 480);
        expect(await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)).toBe("640x480");

        const view = await page.screenshot();
        const whole = await page.screenshot({ fullPage: true, path: join(root, "full.png") });
        const viewSize = pngSize(view);
        const wholeSize = pngSize(whole);
        expect(viewSize.width).toBeGreaterThanOrEqual(640); // more than 640 on a screen with a pixel ratio above 1
        expect(wholeSize.height).toBeGreaterThan(viewSize.height * 2); // 1500 tall against 480
        expect(Buffer.from(whole).equals(await readFile(join(root, "full.png")))).toBe(true);
        await page.close();
      } finally {
        await ext.close();
      }
    },
    90_000,
  );
}
