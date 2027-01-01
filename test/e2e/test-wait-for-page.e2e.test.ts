/**
 * Real-browser check of `ext.waitForPage` and `ext.pages` in Chrome and Firefox: a tab the extension opens becomes a page with all the actions. Opt-in (`bun run test:e2e`).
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

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: waitForPage hands over the tab the extension opens, and pages lists the tabs`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-wfp-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "wfp", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Wfp", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "wfp@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>p</title></head><body><button id="open">Open the guide</button><button id="two">Open two</button><script type="module" src="./main.ts"></script></body></html>\n`);
    await Bun.write(
      join(root, "entrypoints", "popup", "main.ts"),
      `const api = (globalThis as any).browser ?? (globalThis as any).chrome;
document.getElementById("open")!.onclick = () => api.tabs.create({ url: api.runtime.getURL("options/index.html") });
document.getElementById("two")!.onclick = () => { api.tabs.create({ url: api.runtime.getURL("options/index.html?a=1") }); api.tabs.create({ url: api.runtime.getURL("options/index.html?b=2") }); };\n`,
    );
    await Bun.write(join(root, "entrypoints", "options", "index.html"), `<!doctype html><html><head><title>o</title></head><body><h1>Welcome</h1><button id="x">Fine</button></body></html>\n`);
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const popup = await ext.openPage("popup");
      const guide = await ext.waitForPage(() => popup.click({ text: "Open the guide" }));
      expect(guide.url).toContain("options/index.html");
      await guide.expect("h1").toHaveText("Welcome");
      await guide.click("#x");
      expect((await ext.pages()).map((p) => p.url).some((u) => u.includes("popup/index.html"))).toBe(true);

      // Several tabs: url picks the one that is wanted.
      const second = await ext.waitForPage(() => popup.click({ text: "Open two" }), { url: /\?b=2$/ });
      expect(second.url).toEndWith("?b=2");
      await second.expect("h1").toBeVisible();

      await expect(ext.waitForPage(async () => {}, { timeoutMs: 400 })).rejects.toThrow("did not open a page");
    } finally {
      await ext.close();
    }
  }, 120_000);
}

(e2e && findBrowserExecutable("chrome") ? test : test.skip)("chrome: grantHostPermissions grants optional site access at install, on a copy", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-hostperm-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "hp", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "Hp", version: "0.1.0", description: "d", optional_host_permissions: ["http://127.0.0.1/*"] } }));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  const has = async (grant: boolean) => {
    const ext = await launchTestExtension({ rootDir: root, browser: "chrome", headless: true, grantHostPermissions: grant });
    try {
      return await ext.permissions.contains({ origins: ["http://127.0.0.1/*"] });
    } finally {
      await ext.close();
    }
  };
  expect(await has(false)).toBe(false);
  expect(await has(true)).toBe(true);
  // The project's own build still lists it as optional.
  const built = JSON.parse(await Bun.file(join(root, "dist", "chrome-mv3", "manifest.json")).text());
  expect(built.optional_host_permissions).toEqual(["http://127.0.0.1/*"]);
}, 180_000);

(e2e && findBrowserExecutable("chrome") ? test : test.skip)("chrome: a tab opened by a page gets its first request answered by ext.route, every time", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-popup-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "pp", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "Pp", version: "0.1.0", description: "d" } }));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>p</title><button id="go">Open shop</button><script src="./main.ts" type="module"></script>`);
  await Bun.write(join(root, "entrypoints", "popup", "main.ts"), `document.getElementById("go")!.onclick = () => { window.open("https://shop.example.test/item"); };\n`);
  const ext = await launchTestExtension({ rootDir: root, browser: "chrome", headless: true });
  try {
    await ext.route("https://shop.example.test/*", { status: 200, headers: { "content-type": "text/html" }, body: "<!doctype html><title>shop</title><h1>Shop</h1>" });
    const popup = await ext.openPage("popup");
    for (let i = 0; i < 8; i++) {
      // A tab that is not answered by the route would sit on about:blank or fail to load, and this would time out.
      const shop = await ext.waitForPage(() => popup.click("#go"), { url: /shop\.example\.test/, timeoutMs: 6000 });
      await shop.expect("h1").toHaveText("Shop");
      await shop.close();
    }
  } finally {
    await ext.close();
  }
}, 120_000);
