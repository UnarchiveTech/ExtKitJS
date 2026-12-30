import { expect, test } from "bun:test";
import { classifyDevChange } from "../src/dev";

type Row = [file: string | undefined, kind: string, target?: string];

// The support matrix documented in docs/guide/essentials/dev-and-testing.md.
const MATRIX: Row[] = [
  // Content scripts: targeted re-injection, never a full reload.
  ["entrypoints/ads.content.ts", "content-script-reload", "content"],
  ["entrypoints/ads.content/index.ts", "content-script-reload", "content"],
  ["entrypoints/content.ts", "content-script-reload", "content"],
  ["entrypoints/content.css", "content-script-reload", "content"],
  ["entrypoints/content/index.ts", "content-script-reload", "content"],
  ["src/entrypoints/content.ts", "content-script-reload", "content"],
  ["C:\\proj\\entrypoints\\ads.content.ts", "content-script-reload", "content"],
  // UI pages: page reload, CSS swapped without reload.
  ["entrypoints/popup.ts", "html-reload", "popup"],
  ["entrypoints/popup/main.ts", "html-reload", "popup"],
  ["entrypoints/popup/style.css", "css-swap", "popup"],
  ["entrypoints/popup.css", "css-swap", "popup"],
  ["entrypoints/options.html", "html-reload", "options"],
  ["entrypoints/sidepanel/App.tsx", "html-reload", "sidepanel"],
  ["src/entrypoints/newtab/index.html", "html-reload", "newtab"],
  // Background and everything else: full extension reload.
  ["entrypoints/background.ts", "extension-reload", "background"],
  ["entrypoints/background/index.ts", "extension-reload", "background"],
  ["extkit.config.ts", "extension-reload"],
  ["public/icons/16.png", "extension-reload"],
  [undefined, "extension-reload"],
  // Non-entrypoint CSS: stylesheet swap.
  ["src/styles/theme.css", "css-swap"],
];

// Pad every row to 3 entries: bun treats a callback with more params than row items as `done`.
const ROWS = MATRIX.map((r) => [r[0], r[1], r[2]] as [string | undefined, string, string | undefined]);

test.each(ROWS)("classifyDevChange(%p) -> %s", (file, kind, target) => {
  const got = classifyDevChange(file);
  expect(got.kind).toBe(kind as any);
  expect(got.target).toBe(target);
});

test("shared code that merely looks like an entrypoint triggers a full reload (regression)", () => {
  // Used to be classified as content/popup/options updates, leaving the background stale.
  for (const file of [
    "src/shared/content/helpers.ts",
    "src/lib/content/dom.ts",
    "src/utils/options.ts",
    "src/utils/popup.ts",
    "src/components/popup-banner.ts",
    "src/shared/greeting.ts",
  ]) {
    expect(classifyDevChange(file).kind).toBe("extension-reload");
  }
});

test("the browser support table in the docs names every update kind the dev server can send", async () => {
  const doc = await Bun.file(new URL("../docs/docs/guide/essentials/dev-and-testing.md", import.meta.url)).text();
  const section = doc.slice(doc.indexOf("### Support by browser"));
  expect(section.length).toBeGreaterThan(0);
  for (const heading of ["Content script re-injected", "Popup, options, side panel", "Stylesheet swap", "Background change", "Several files at once", "Tested"]) {
    expect(section).toContain(heading);
  }
  for (const column of ["Chrome, Edge, Opera (MV3)", "Firefox (MV3)", "Firefox (MV2)", "Safari"]) {
    expect(section).toContain(column);
  }
  // Every kind the classifier returns for the rows of MATRIX is described by one of those rows.
  const kinds = new Set(MATRIX.map((r) => classifyDevChange(r[0]).kind));
  expect([...kinds].sort()).toEqual(["content-script-reload", "css-swap", "extension-reload", "html-reload"]);
});
