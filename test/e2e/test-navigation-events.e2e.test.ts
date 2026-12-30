/**
 * Real-browser check in Chrome and Firefox of `page.reload/goto/goBack/goForward/waitForURL`, of `page.on("console" | "pageerror")`, and of `chromiumArgs`.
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

async function project(browser: "chrome" | "firefox", extra: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-nav-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "nav", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Nav", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "nav@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  // A counter that is read from the document's own load: a reload gives a new number.
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>p</title></head><body><p id="load">0</p><script type="module" src="./main.ts"></script></body></html>\n`);
  await Bun.write(
    join(root, "entrypoints", "popup", "main.ts"),
    `const n = Number(sessionStorage.getItem("loads") ?? "0") + 1; sessionStorage.setItem("loads", String(n)); document.getElementById("load")!.textContent = String(n);\n`,
  );
  await Bun.write(join(root, "entrypoints", "options", "index.html"), `<!doctype html><html><head><title>o</title></head><body><p id="here">options</p></body></html>\n`);
  return launchTestExtension({ rootDir: root, browser, headless: true, ...extra });
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: reload, goto, goBack, goForward and waitForURL wait for the new document`, async () => {
    const ext = await project(browser);
    try {
      const page = await ext.openPage("popup");
      await page.waitFor("#load");
      expect(await page.text("#load")).toBe("1");
      await page.reload();
      expect(await page.text("#load")).toBe("2"); // the new document, not the old one
      await page.goto("options");
      expect(await page.text("#here")).toBe("options");
      expect(await page.currentUrl()).toContain("options/index.html");
      await page.goBack();
      expect(await page.currentUrl()).toContain("popup");
      await page.waitFor("#load");
      await page.goForward();
      expect(await page.text("#here")).toBe("options");
      expect(await page.waitForURL(/options\/index\.html$/)).toContain("options/index.html");
      await expect(page.waitForURL("nothing", { timeoutMs: 300 })).rejects.toThrow("never matched");
      await page.goto(`${await page.currentUrl()}#frag`);
      expect(await page.currentUrl()).toEndWith("#frag");
    } finally {
      await ext.close();
    }
  }, 120_000);

  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: page.on delivers console messages and uncaught errors, and stops when asked`, async () => {
    const ext = await project(browser);
    try {
      const page = await ext.openPage("popup");
      await page.waitFor("#load");
      const logs: string[] = [];
      const errors: string[] = [];
      const off = page.on("console", (m) => logs.push(`${m.type}:${m.text}`));
      page.on("pageerror", (e) => errors.push(e.message));
      await page.evaluate(`console.log("hello", { a: 1 }); console.warn("careful"); setTimeout(() => { throw new Error("boom") }, 0); setTimeout(() => { Promise.reject(new Error("rejected")) }, 0); 1`);
      for (let i = 0; i < 40 && (logs.length < 2 || errors.length < 2); i++) await Bun.sleep(50);
      expect(logs).toEqual(['log:hello {"a":1}', "warn:careful"]);
      expect(errors.sort()).toEqual(["boom", "rejected"]);
      off();
      await page.evaluate(`console.log("after off")`);
      await Bun.sleep(300);
      expect(logs).toHaveLength(2);
      // A reloaded page is watched again.
      page.on("console", (m) => logs.push(`${m.type}:${m.text}`));
      await page.reload();
      await Bun.sleep(300); // the new document is watched from the next poll
      await page.evaluate(`console.info("after reload")`);
      for (let i = 0; i < 40 && !logs.includes("info:after reload"); i++) await Bun.sleep(50);
      expect(logs).toContain("info:after reload");
    } finally {
      await ext.close();
    }
  }, 120_000);
}

(e2e && findBrowserExecutable("chrome") ? test : test.skip)("chrome: chromiumArgs reach the browser", async () => {
  const ext = await project("chrome", { chromiumArgs: ["--user-agent=ExtKitArgs/1"] });
  try {
    const page = await ext.openPage("popup");
    expect(await page.evaluate<string>("navigator.userAgent")).toBe("ExtKitArgs/1");
  } finally {
    await ext.close();
  }
}, 120_000);
