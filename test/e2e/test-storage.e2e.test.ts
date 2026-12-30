/**
 * Real-browser check of `ext.storage` from `launchTestExtension`, in Chrome and in Firefox. Opt-in (`bun run test:e2e`).
 *
 * The test writes to the extension's storage from outside, then reads it from the extension's own popup, and the other way
 * round, so it proves the helper reaches the storage the extension really uses.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const enabled = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-storage-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "storage-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({ manifestVersion: 3, manifest: { name: "Storage probe", version: "0.1.0", description: "Probe", permissions: ["storage"] } }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><body><p id="out">waiting</p><script type="module" src="./main.ts"></script></body></html>\n`);
  await Bun.write(
    join(root, "entrypoints", "popup", "main.ts"),
    `const api = (globalThis as any).browser?.storage ? (globalThis as any).browser : (globalThis as any).chrome;
api.storage.local.get("seed", (v: any) => { document.getElementById("out")!.textContent = "seed=" + (v?.seed ?? "none"); });
`,
  );
  return root;
}

async function check(browser: "chrome" | "firefox") {
  const ext = await launchTestExtension({ rootDir: await project(), browser });
  try {
    await ext.storage.clear();
    await ext.storage.set({ seed: "from-the-test", nested: { n: [1, 2] } });
    expect(await ext.storage.get("seed")).toEqual({ seed: "from-the-test" });
    expect(await ext.storage.get()).toEqual({ seed: "from-the-test", nested: { n: [1, 2] } });

    // The extension's own page sees what the test wrote.
    const popup = await ext.openPage("popup");
    let text = "";
    for (let i = 0; i < 40 && text !== "seed=from-the-test"; i++) {
      text = await popup.evaluate<string>("document.getElementById('out').textContent");
      if (text !== "seed=from-the-test") await Bun.sleep(150);
    }
    expect(text).toBe("seed=from-the-test");

    // And the other way round: the page writes, the test reads.
    await popup.evaluate(`new Promise((resolve) => { const api = globalThis.browser?.storage ? globalThis.browser : globalThis.chrome; api.storage.local.set({ fromPage: 7 }, () => resolve(true)); })`);
    expect((await ext.storage.get("fromPage")).fromPage).toBe(7);

    await ext.storage.remove("seed");
    expect(await ext.storage.get("seed")).toEqual({});
    await ext.storage.clear();
    expect(await ext.storage.get()).toEqual({});
    await popup.close();
  } finally {
    await ext.close();
  }
}

const chrome = enabled && findBrowserExecutable("chrome") ? test : test.skip;
const firefox = enabled && findBrowserExecutable("firefox") ? test : test.skip;

chrome("Chrome: ext.storage writes and reads the storage the extension uses", () => check("chrome"), 90_000);
firefox("Firefox: ext.storage writes and reads the storage the extension uses", async () => {
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  try {
    await check("firefox");
  } finally {
    delete process.env.MOZ_HEADLESS;
  }
}, 120_000);
