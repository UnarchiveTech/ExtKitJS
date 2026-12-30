/**
 * Real-browser check of the real mouse and keyboard (`page.mouse`, `page.keyboard`, `click({ real: true })`, `hover`) in Chrome and in Firefox.
 * The page has a button that an overlay covers: a scripted click reaches it, a real one must not. Opt-in (`bun run test:e2e`).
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

const PAGE = `<!doctype html><html><body style="margin:0;height:3000px">
<button id="covered" style="position:absolute;left:20px;top:20px;width:120px;height:40px">covered</button>
<div id="overlay" style="position:absolute;left:0;top:0;width:200px;height:100px;background:#eee;opacity:.5">overlay</div>
<button id="open" style="position:absolute;left:20px;top:120px;width:120px;height:40px">open</button>
<div id="hover" style="position:absolute;left:20px;top:180px;width:120px;height:40px;background:#ccc">hover me</div>
<div id="area" style="position:absolute;left:20px;top:240px;width:160px;height:60px;background:#9cf">area</div>
<input id="field" style="position:absolute;left:20px;top:320px;width:200px" />
<form id="form"><input id="q" style="position:absolute;left:20px;top:360px;width:200px" /></form>
<pre id="log" style="position:absolute;left:20px;top:420px"></pre>
<script type="module" src="./main.ts"></script></body></html>\n`;

const SCRIPT = `
const log: string[] = [];
const out = document.getElementById("log")!;
const note = (s: string) => { log.push(s); out.textContent = log.join(","); (window as any).__log = log; };
(window as any).__log = log;
document.getElementById("covered")!.addEventListener("click", () => note("covered"));
document.getElementById("open")!.addEventListener("click", () => note("open"));
document.getElementById("hover")!.addEventListener("mouseover", () => note("hover"));
const area = document.getElementById("area")!;
area.addEventListener("dblclick", () => note("dbl"));
area.addEventListener("contextmenu", (e) => { e.preventDefault(); note("ctx"); });
window.addEventListener("wheel", () => note("wheel"), { passive: true });
const field = document.getElementById("field") as HTMLInputElement;
field.addEventListener("keydown", (e) => note("kd:" + e.key));
document.getElementById("form")!.addEventListener("submit", (e) => { e.preventDefault(); note("submit:" + (document.getElementById("q") as HTMLInputElement).value); });
`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: real pointer and keys reach the page as a person's would`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "extkit-e2e-input-"));
      roots.push(root);
      await Bun.write(join(root, "package.json"), JSON.stringify({ name: "inp", version: "1.0.0", private: true }));
      await Bun.write(
        join(root, "extkit.config.jsonc"),
        JSON.stringify({ manifestVersion: 3, manifest: { name: "Inp", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "inp@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
      );
      await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
      await Bun.write(join(root, "entrypoints", "popup", "index.html"), PAGE);
      await Bun.write(join(root, "entrypoints", "popup", "main.ts"), SCRIPT);
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true, windowSize: { width: 900, height: 700 } });
      const logOf = async (page: { evaluate: <T>(fn: () => T) => Promise<T> }) => page.evaluate(() => ((window as unknown as { __log: string[] }).__log ?? []).join(","));
      try {
        const page = await ext.openPage("popup");
        await page.waitFor("#covered");
        await page.waitFor("#log", { state: "visible" }).catch(() => {});

        // The page's own click reaches a covered button; a real one lands on the overlay instead.
        await page.click("#covered");
        expect(await logOf(page)).toBe("covered");
        // A real click on a covered button is an error that names the cover, and nothing is clicked.
        await expect(page.click("#covered", { real: true })).rejects.toThrow('<div#overlay> "overlay"');
        expect(await logOf(page)).toBe("covered");
        await page.click("#open", { real: true });
        expect(await logOf(page)).toBe("covered,open");

        await page.hover("#hover");
        expect(await logOf(page)).toBe("covered,open,hover");

        const box = await page.boundingBox("#area");
        await page.mouse.click(box.x + 10, box.y + 10, { clickCount: 2 });
        await page.mouse.click(box.x + 10, box.y + 10, { button: "right" });
        expect(await logOf(page)).toContain("dbl");
        expect(await logOf(page)).toContain("ctx");

        await page.mouse.wheel(0, 400);
        let scrolled = 0;
        for (let i = 0; i < 40 && scrolled === 0; i++) { // scrolling is animated
          scrolled = await page.evaluate(() => window.scrollY);
          if (scrolled === 0) await Bun.sleep(50);
        }
        expect(scrolled).toBeGreaterThan(0);

        // Keys: typed characters are keydown events and end up in the field; Control+A then a letter replaces them; Enter in a field submits its form.
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.click("#field", { real: true });
        await page.keyboard.type("Hi");
        expect(await page.value("#field")).toBe("Hi");
        expect(await logOf(page)).toContain("kd:H,kd:i");
        await page.keyboard.press("ControlOrMeta+A");
        await page.keyboard.type("x");
        expect(await page.value("#field")).toBe("x");
        await page.keyboard.press("Backspace");
        expect(await page.value("#field")).toBe("");
        await page.click("#q", { real: true });
        await page.keyboard.type("go");
        await page.keyboard.press("Enter");
        expect(await logOf(page)).toContain("submit:go");
        await page.close();
      } finally {
        await ext.close();
      }
    },
    90_000,
  );
}
