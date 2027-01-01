/**
 * Real-browser check of the `launchTestExtension` options: a folder that is already built (copied, so the folder that ships is left alone), no window,
 * and a window size. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, findBrowserExecutable, launchTestExtension } from "../../src";

const e2e = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

for (const browser of ["chrome", "firefox"] as const) {
(e2e && findBrowserExecutable(browser) ? test : test.skip)(
  `${browser}: a prebuilt folder is tested as it is, in a headless window of the size asked for, and the folder is left unchanged`,
  async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-options-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "opts", version: "1.0.0", private: true }));
    await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "Opts", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "opts@test.dev", data_collection_permissions: { required: ["none"] } } } } }));
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><body><p id="w"></p><script type="module" src="./main.ts"></script></body></html>\n`);
    await Bun.write(join(root, "entrypoints", "popup", "main.ts"), `document.getElementById("w")!.textContent = "SHIPPED";\n`);
    const shipped = (await buildExtension(root, { browser })).outDir;
    const before = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: shipped }))).sort();

    const ext = await launchTestExtension({ rootDir: root, browser, outDir: shipped, headless: true, windowSize: { width: 500, height: 420 } });
    try {
      expect(ext.outDir).not.toBe(shipped); // a copy was loaded
      const page = await ext.openPage("popup/index.html");
      // The page's module script runs just after the page opens, so wait for it.
      let text = "";
      for (let i = 0; i < 50 && text !== "SHIPPED"; i++) {
        text = (await page.evaluate(() => document.getElementById("w")!.textContent ?? "")) as string;
        if (text !== "SHIPPED") await Bun.sleep(100);
      }
      expect(text).toBe("SHIPPED");
      expect(await page.evaluate(() => window.outerWidth)).toBe(500);
      expect(await page.evaluate(() => window.outerHeight)).toBe(420);
      await expect(ext.openPage("popup.html")).rejects.toThrow("is not in the build");
    } finally {
      await ext.close();
    }
    expect((await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: shipped }))).sort()).toEqual(before); // no test page left in the shipped folder
  },
  90_000,
);
}

(e2e && findBrowserExecutable("firefox") ? test : test.skip)("firefox: six launches at once each get their own browser", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-par-"));
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "par", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Par", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "par@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>p</title>`);
  const exts = await Promise.all(Array.from({ length: 6 }, () => launchTestExtension({ rootDir: root, browser: "firefox", headless: true })));
  try {
    for (const ext of exts) expect(await (await ext.openPage("popup")).evaluate(() => document.title)).toBe("p");
  } finally {
    await Promise.all(exts.map((e) => e.close()));
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);

(e2e && findBrowserExecutable("firefox") ? test : test.skip)("firefox: closeSidebar launches with a sidebar extension and leaves no sidebar page (headless Firefox may not open one at all)", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-side-"));
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "sd", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({
      manifestVersion: 3,
      manifest: {
        name: "Sd",
        version: "0.1.0",
        description: "d",
        sidebar_action: { default_panel: "sidebar/index.html", default_title: "S" },
        browser_specific_settings: { gecko: { id: "sd@test.dev", data_collection_permissions: { required: ["none"] } } },
      },
    }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>p</title>`);
  await Bun.write(join(root, "public", "sidebar", "index.html"), `<!doctype html><title>side</title><body>side</body>`);
  const sidebarOpen = async (ext: Awaited<ReturnType<typeof launchTestExtension>>) => (await ext.pages()).some((p) => p.url.includes("sidebar/index.html"));
  try {
    const closed = await launchTestExtension({ rootDir: root, browser: "firefox", headless: true, closeSidebar: true });
    try {
      await Bun.sleep(500);
      expect(await sidebarOpen(closed)).toBe(false);
    } finally {
      await closed.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
