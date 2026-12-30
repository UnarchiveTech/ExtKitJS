/**
 * Real-browser check of `page.cdp` (raw DevTools Protocol commands and events): works in Chrome, says so in Firefox. Opt-in (`bun run test:e2e`).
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

async function project(browser: "chrome" | "firefox") {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-cdp-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "cdp", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Cdp", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "cdp@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>p</title></head><body><p>hi</p></body></html>\n`);
  return launchTestExtension({ rootDir: root, browser, headless: true });
}

(e2e && findBrowserExecutable("chrome") ? test : test.skip)("chrome: page.cdp sends raw commands, keeps an emulation, and delivers events", async () => {
  const ext = await project("chrome");
  try {
    const page = await ext.openPage("popup");
    const title = await page.cdp.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.title", returnByValue: true });
    expect(title.result.value).toBe("p");

    // An emulation set over page.cdp stays in force.
    await page.cdp.send("Emulation.setUserAgentOverride", { userAgent: "ExtKitTest/1" });
    expect(await page.evaluate<string>("navigator.userAgent")).toBe("ExtKitTest/1");

    // Events: a console call arrives once the domain is enabled; the returned function stops it.
    await page.cdp.send("Runtime.enable");
    const seen: string[] = [];
    const off = page.cdp.on("Runtime.consoleAPICalled", (p) => seen.push(String(p.args[0].value)));
    await page.evaluate(`console.log("one")`);
    await Bun.sleep(300);
    off();
    await page.evaluate(`console.log("two")`);
    await Bun.sleep(300);
    expect(seen).toEqual(["one"]);

    await expect(page.cdp.send("No.suchMethod")).rejects.toThrow();
  } finally {
    await ext.close();
  }
}, 120_000);

(e2e && findBrowserExecutable("firefox") ? test : test.skip)("firefox: page.cdp says it is Chrome only", async () => {
  const ext = await project("firefox");
  try {
    const page = await ext.openPage("popup");
    await expect(page.cdp.send("Runtime.evaluate")).rejects.toThrow("Chrome only");
    expect(() => page.cdp.on("Network.requestWillBeSent", () => {})).toThrow("Chrome");
  } finally {
    await ext.close();
  }
}, 120_000);
