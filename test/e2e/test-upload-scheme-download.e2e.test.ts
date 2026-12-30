/**
 * Real-browser check of file upload, the colour scheme and downloads from `launchTestExtension`, in Chrome and in Firefox. Opt-in (`bun run test:e2e`).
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

const PAGE = `<!doctype html><html><head><style>
body { background: white; color: black; } @media (prefers-color-scheme: dark) { body { background: black; color: white; } }
</style></head><body>
<label>Pick a file <input type="file" id="f" multiple style="display:none" /></label>
<p id="names">none</p>
<button id="dl">Export</button>
<button id="dl-xlsx">Sheet</button><button id="dl-html">Page</button><button id="dl-odd">Odd</button>
<script type="module" src="./main.ts"></script></body></html>\n`;

const SCRIPT = `
document.getElementById("dl")!.addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["id,name\\n1,Ada\\n"], { type: "text/csv" }));
  a.download = "export.csv";
  document.body.append(a);
  a.click();
  a.remove();
});
const give = (id: string, name: string, type: string) => document.getElementById(id)!.addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["data"], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
});
give("dl-xlsx", "book.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
give("dl-html", "page.html", "text/html");
give("dl-odd", "thing.xyz", "application/x-something-unknown");
const f = document.getElementById("f") as HTMLInputElement;
f.addEventListener("change", async () => {
  const parts: string[] = [];
  for (const file of Array.from(f.files ?? [])) parts.push(file.name + ":" + (await file.text()));
  document.getElementById("names")!.textContent = parts.join("|");
});
`;

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-extras-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "extras", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Extras", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "extras@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), PAGE);
  await Bun.write(join(root, "entrypoints", "popup", "main.ts"), SCRIPT);
  return root;
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: a file is chosen in a hidden file input, as the file dialog would`,
    async () => {
      const root = await project();
      await Bun.write(join(root, "a.txt"), "alpha");
      await Bun.write(join(root, "b.txt"), "beta");
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
      try {
        const page = await ext.openPage("popup");
        await page.setInputFiles({ label: "Pick a file" }, [join(root, "a.txt"), join(root, "b.txt")]);
        await page.waitFor({ text: "a.txt:alpha|b.txt:beta" });
        expect(await page.text("#names")).toBe("a.txt:alpha|b.txt:beta");
        await expect(page.setInputFiles("#f", join(root, "missing.txt"))).rejects.toThrow("does not exist");
        await expect(page.setInputFiles("#names", join(root, "a.txt"), { timeoutMs: 300 })).rejects.toThrow("not a file input");
        await page.close();
      } finally {
        await ext.close();
      }
    },
    90_000,
  );
}

const bodyColor = (page: { evaluate: <T>(fn: () => T) => Promise<T> }) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: the colour scheme is chosen at launch, and in Chrome changed on an open page`,
    async () => {
      const dark = await launchTestExtension({ rootDir: await project(), browser, headless: true, colorScheme: "dark" });
      try {
        const page = await dark.openPage("popup");
        expect(await bodyColor(page)).toBe("rgb(0, 0, 0)");
        if (browser === "chrome") {
          await page.setColorScheme("light");
          expect(await bodyColor(page)).toBe("rgb(255, 255, 255)");
          await page.setColorScheme("dark");
          expect(await bodyColor(page)).toBe("rgb(0, 0, 0)");
        } else {
          await page.setColorScheme("dark"); // what it started with: allowed
          await expect(page.setColorScheme("light")).rejects.toThrow("when it starts");
        }
        await page.close();
      } finally {
        await dark.close();
      }
      const light = await launchTestExtension({ rootDir: await project(), browser, headless: true, colorScheme: "light" });
      try {
        const page = await light.openPage("popup");
        expect(await bodyColor(page)).toBe("rgb(255, 255, 255)");
        await page.close();
      } finally {
        await light.close();
      }
    },
    120_000,
  );
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: a download is saved in the test's folder and waited for`,
    async () => {
      const ext = await launchTestExtension({ rootDir: await project(), browser, headless: true });
      let dir = "";
      try {
        dir = ext.downloadDir;
        const page = await ext.openPage("popup");
        const file = await ext.waitForDownload(() => page.click({ text: "Export" }, { real: true }));
        expect(file.name).toBe("export.csv");
        expect(file.path.startsWith(ext.downloadDir)).toBe(true);
        expect(await Bun.file(file.path).text()).toBe("id,name\n1,Ada\n");
        expect(file.size).toBe(14);
        await expect(ext.waitForDownload(async () => {}, { timeoutMs: 400 })).rejects.toThrow("No download finished");
        await page.close();
      } finally {
        await ext.close();
      }
      expect(await Bun.file(dir).exists()).toBe(false); // the folder is gone with the test
    },
    90_000,
  );
}

const matches = (page: { evaluate: <T>(fn: (q: string) => T, ...a: unknown[]) => Promise<T> }, query: string) => page.evaluate((q: string) => matchMedia(q).matches, query);

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: reduced motion is chosen at launch, and in Chrome changed (with forced colours) on an open page`,
    async () => {
      const ext = await launchTestExtension({ rootDir: await project(), browser, headless: true, reducedMotion: "reduce" });
      try {
        const page = await ext.openPage("popup");
        expect(await matches(page, "(prefers-reduced-motion: reduce)")).toBe(true);
        if (browser === "chrome") {
          await page.setReducedMotion("no-preference");
          expect(await matches(page, "(prefers-reduced-motion: reduce)")).toBe(false);
          await page.setForcedColors("active");
          await page.setColorScheme("dark"); // set together with the others, not instead of them
          expect(await matches(page, "(forced-colors: active)")).toBe(true);
          expect(await matches(page, "(prefers-color-scheme: dark)")).toBe(true);
          await page.setForcedColors("system");
          expect(await matches(page, "(forced-colors: active)")).toBe(false);
          // The size is reported at once after resizing.
          await page.setViewportSize(360, 640);
          expect(await page.evaluate(() => innerWidth)).toBe(360);
        } else {
          await page.setReducedMotion("reduce"); // what it started with: allowed
          await expect(page.setReducedMotion("no-preference")).rejects.toThrow("when it starts");
          await expect(page.setForcedColors("active")).rejects.toThrow("Firefox cannot");
        }
        await page.close();
      } finally {
        await ext.close();
      }
    },
    90_000,
  );
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: downloads of other file types are saved without a prompt, and the same name written again is seen`,
    async () => {
      const ext = await launchTestExtension({ rootDir: await project(), browser, headless: true });
      try {
        const page = await ext.openPage("popup");
        for (const [button, name] of [["Sheet", "book.xlsx"], ["Page", "page.html"], ["Odd", "thing.xyz"]] as const) {
          const file = await ext.waitForDownload(() => page.click({ text: button }, { real: true }));
          expect(file.name).toBe(name);
        }
        // The same download again: the browser may rename it or write over it; either way it is a new file for the test.
        const again = await ext.waitForDownload(() => page.click({ text: "Sheet" }, { real: true }));
        expect(again.name.startsWith("book")).toBe(true);
        await page.close();
      } finally {
        await ext.close();
      }
    },
    120_000,
  );
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(
    `${browser}: a download the background starts with saveAs: true is saved without a dialog`,
    async () => {
      const root = await project();
      const config = JSON.parse(await Bun.file(join(root, "extkit.config.jsonc")).text());
      config.manifest.permissions = ["downloads"];
      await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify(config));
      const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
      try {
        const server = Bun.serve({ port: 0, fetch: () => new Response("saved", { headers: { "content-type": "application/octet-stream" } }) });
        let file: { name: string; path: string; size: number };
        try {
          file = await ext.waitForDownload(() =>
            ext.serviceWorker.evaluate((url: string) => {
              const g = globalThis as unknown as { browser?: { downloads: { download: (o: object) => Promise<number> } }; chrome: { downloads: { download: (o: object) => Promise<number> } } };
              return (g.browser ?? g.chrome).downloads.download({ url, filename: "saveas.txt", saveAs: true });
            }, `http://127.0.0.1:${server.port}/saveas.txt`),
          );
        } finally {
          server.stop(true);
        }
        expect(file.name).toBe("saveas.txt"); // the extension's filename, not the address's
        expect(await Bun.file(file.path).text()).toBe("saved");
        // The same call from an extension page (a popup), as a click on a button would make it.
        const server2 = Bun.serve({ port: 0, fetch: () => new Response("from page", { headers: { "content-type": "application/octet-stream" } }) });
        try {
          const page = await ext.openPage("popup");
          const again = await ext.waitForDownload(() =>
            page.evaluate((url: string) => {
              const g = globalThis as unknown as { browser?: { downloads: { download: (o: object) => Promise<number> } }; chrome: { downloads: { download: (o: object) => Promise<number> } } };
              return (g.browser ?? g.chrome).downloads.download({ url, filename: "page.txt", saveAs: true });
            }, `http://127.0.0.1:${server2.port}/page.txt`),
          );
          expect(again.name).toBe("page.txt");
          // A blob has no name in its address: the file is still called what the extension asked.
          const blob = await ext.waitForDownload(() =>
            page.evaluate(() => {
              const g = globalThis as unknown as { browser?: { downloads: { download: (o: object) => Promise<number> } }; chrome: { downloads: { download: (o: object) => Promise<number> } } };
              return (g.browser ?? g.chrome).downloads.download({ url: URL.createObjectURL(new Blob(["{}"], { type: "application/json" })), filename: "a.json", saveAs: true });
            }),
          );
          expect(blob.name).toBe("a.json");
          expect(await Bun.file(again.path).text()).toBe("from page");
        } finally {
          server2.stop(true);
        }
      } finally {
        await ext.close();
      }
    },
    90_000,
  );
}
