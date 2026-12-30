/**
 * Real-Firefox (and Chrome) check of `extkitjs/puppeteer` and `extkitjs/selenium`. Opt-in (`bun run test:e2e`).
 *
 * Neither Puppeteer nor Selenium is a dependency of this repository, so the tests run only where they are installed. Point
 * the test at a project folder that has them in its node_modules:
 *
 *   EXTKIT_E2E_PUPPETEER=/path/to/project   (has node_modules/puppeteer-core or puppeteer, 24 or later)
 *   EXTKIT_E2E_SELENIUM=/path/to/project    (has node_modules/selenium-webdriver)
 *   EXTKIT_E2E_WEBDRIVERIO=/path/to/project  (has node_modules/webdriverio)
 *   EXTKIT_E2E_GECKODRIVER=/path/to/geckodriver   (optional; otherwise Selenium or WebdriverIO finds or fetches one)
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable } from "../../src";
import { launchPuppeteerExtension } from "../../src/puppeteer";
import { launchSeleniumFirefoxExtension } from "../../src/selenium";
import { launchWebdriverioFirefoxExtension } from "../../src/webdriverio";

const enabled = process.env.EXTKIT_E2E === "1";
const CLI = [process.execPath, join(import.meta.dir, "..", "..", "src", "cli.ts")];
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

function load<T>(projectDir: string | undefined, name: string): T | undefined {
  if (!projectDir) return undefined;
  try {
    const mod = createRequire(join(projectDir, "package.json"))(name) as { default?: T } & T;
    return (mod.default ?? mod) as T;
  } catch {
    return undefined;
  }
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-drivers-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "drivers-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "Drivers probe", version: "0.1.0", description: "Probe", permissions: ["storage"], browser_specific_settings: { gecko: { id: "drivers@extkit.test" } } } };\n`,
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><body><p id="t">popup of the probe</p></body></html>\n`);
  return root;
}

const puppeteer = enabled ? load<{ launch: never }>(process.env.EXTKIT_E2E_PUPPETEER, "puppeteer-core") ?? load<{ launch: never }>(process.env.EXTKIT_E2E_PUPPETEER, "puppeteer") : undefined;
const selenium = enabled ? load<Record<string, unknown>>(process.env.EXTKIT_E2E_SELENIUM, "selenium-webdriver") : undefined;
const seleniumFirefox = enabled ? load<Record<string, unknown>>(process.env.EXTKIT_E2E_SELENIUM, "selenium-webdriver/firefox") : undefined;
const webdriverio = enabled ? load<Record<string, unknown>>(process.env.EXTKIT_E2E_WEBDRIVERIO, "webdriverio") : undefined;
const hasFirefox = Boolean(findBrowserExecutable("firefox"));
const hasChrome = Boolean(findBrowserExecutable("chrome"));

const puppeteerFirefox = puppeteer && hasFirefox ? test : test.skip;
const puppeteerChrome = puppeteer && hasChrome ? test : test.skip;
const webdriverioFirefox = webdriverio && hasFirefox ? test : test.skip;
const seleniumFirefoxTest = selenium && seleniumFirefox && hasFirefox ? test : test.skip;

puppeteerFirefox("Puppeteer + Firefox: the add-on is installed, its popup opens and its storage works across tabs", async () => {
  const ext = await launchPuppeteerExtension(puppeteer as never, { browser: "firefox", rootDir: await project(), extkitCommand: CLI });
  try {
    expect(ext.browserName).toBe("firefox");
    expect(ext.geckoId).toBe("drivers@extkit.test");
    const page = (await ext.openPage("popup/index.html")) as unknown as {
      $eval(selector: string, fn: (e: Element) => string | null): Promise<string | null>;
      evaluate<T>(fn: () => T | Promise<T>): Promise<T>;
    };
    expect(await page.$eval("#t", (e) => e.textContent)).toBe("popup of the probe");
    // The address the helper reports is the one the add-on really has.
    expect(await page.evaluate(() => (globalThis as unknown as { browser: { runtime: { getURL(p: string): string } } }).browser.runtime.getURL("popup/index.html"))).toBe(ext.extensionUrl("popup/index.html"));
    await page.evaluate(() => (globalThis as unknown as { browser: { storage: { local: { set(v: object): Promise<void> } } } }).browser.storage.local.set({ k: 1 }));
    const second = (await ext.openPage("popup/index.html")) as unknown as { evaluate<T>(fn: () => T | Promise<T>): Promise<T> };
    expect(await second.evaluate(() => (globalThis as unknown as { browser: { storage: { local: { get(): Promise<object> } } } }).browser.storage.local.get())).toEqual({ k: 1 });
  } finally {
    await ext.close();
  }
}, 120_000);

puppeteerChrome("Puppeteer + Chrome: the extension is loaded and its popup opens", async () => {
  const ext = await launchPuppeteerExtension(puppeteer as never, { browser: "chrome", rootDir: await project(), extkitCommand: CLI });
  try {
    expect(ext.browserName).toBe("chrome");
    const page = (await ext.openPage("popup/index.html")) as unknown as { $eval(selector: string, fn: (e: Element) => string | null): Promise<string | null> };
    expect(await page.$eval("#t", (e) => e.textContent)).toBe("popup of the probe");
  } finally {
    await ext.close();
  }
}, 120_000);

seleniumFirefoxTest("Selenium + Firefox: the add-on is installed and its popup opens", async () => {
  const ext = await launchSeleniumFirefoxExtension(
    { Builder: (selenium as { Builder: never }).Builder, firefox: seleniumFirefox as never },
    { rootDir: await project(), geckodriverPath: process.env.EXTKIT_E2E_GECKODRIVER, extkitCommand: CLI },
  );
  try {
    expect(ext.geckoId).toBe("drivers@extkit.test");
    await ext.openPage("popup/index.html");
    const driver = ext.driver as unknown as { executeScript<T>(script: string): Promise<T> };
    expect(await driver.executeScript<string>("return document.getElementById('t').textContent")).toBe("popup of the probe");
    expect(await driver.executeScript<string>("return browser.runtime.id")).toBe("drivers@extkit.test");
  } finally {
    await ext.close();
  }
}, 120_000);

webdriverioFirefox("WebdriverIO + Firefox: the add-on is installed over BiDi and its popup opens", async () => {
  const ext = await launchWebdriverioFirefoxExtension(webdriverio as never, { rootDir: await project(), geckodriverPath: process.env.EXTKIT_E2E_GECKODRIVER, extkitCommand: CLI });
  try {
    expect(ext.geckoId).toBe("drivers@extkit.test");
    await ext.openPage("popup/index.html");
    const browser = ext.browser as unknown as { $(selector: string): Promise<{ getText(): Promise<string> }>; execute<T>(fn: () => T): Promise<T> };
    expect(await (await browser.$("#t")).getText()).toBe("popup of the probe");
    expect(await browser.execute(() => (globalThis as unknown as { browser: { runtime: { id: string } } }).browser.runtime.id)).toBe("drivers@extkit.test");
  } finally {
    await ext.close();
  }
}, 120_000);
