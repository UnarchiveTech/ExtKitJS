/**
 * Real-Firefox check that an extension's own pages open. Opt-in (`bun run test:e2e:firefox`).
 *
 * Firefox's WebDriver BiDi refuses to open a moz-extension:// page, and does not say what an add-on's address is, unless
 * Firefox was started with system access. extkit starts it that way; this proves the popup really opens and runs.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { launchTestExtension } from "../../src";

const run = process.env.EXTKIT_E2E === "1" ? test : test.skip;

run("the popup of a Firefox add-on opens and its script runs", async () => {
  // Built in place: the example imports the runtime from this repository, and its output folder is ignored by git.
  const root = join(import.meta.dir, "..", "..", "examples", "chrome-mv3-basic");
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  const ext = await launchTestExtension({ rootDir: root, browser: "firefox" });
  try {
    const popup = await ext.openPage("popup");
    expect(await popup.evaluate<string>("location.href")).toMatch(/^moz-extension:\/\/[0-9a-f-]+\/popup\.html$/);
    expect(await popup.evaluate<string>("document.title")).toBe("Extkit Popup");
  } finally {
    delete process.env.MOZ_HEADLESS;
    await ext.close();
  }
}, 90000);
