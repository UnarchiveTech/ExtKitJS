import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBundlerOnlyWar } from "../bench/case-study-lib";
import { extractContentScriptMeta } from "../src/build/entrypoints";
import { rebaseCssPackageUrls } from "../src/frameworks/tailwind";

test("rebaseCssPackageUrls rebases relative ./files/*.woff2 URLs from @imported npm CSS packages", () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-fontsource-"));
  try {
    const pkgDir = join(dir, "node_modules", "@fontsource-variable", "inter");
    mkdirSync(join(pkgDir, "files"), { recursive: true });
    mkdirSync(join(dir, "entrypoints", "popup"), { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "@fontsource-variable/inter", main: "index.css" }));
    writeFileSync(join(pkgDir, "index.css"), '@font-face { src: url(./files/inter-latin.woff2) format("woff2"); }\n');
    writeFileSync(join(pkgDir, "files", "inter-latin.woff2"), "font");

    const rawCss = '@import "@fontsource-variable/inter";\n';
    const compiledCss = '@font-face { font-family: "Inter"; src: url(./files/inter-latin.woff2) format("woff2-variations"); }\n';
    const cssFile = join(dir, "entrypoints", "popup", "style.css");
    const out = rebaseCssPackageUrls(compiledCss, cssFile, dir, rawCss);
    expect(out).toContain("node_modules/@fontsource-variable/inter/files/inter-latin.woff2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractContentScriptMeta resolves imported const string-array matches and spreads without executing code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-matches-const-"));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    mkdirSync(join(dir, "entrypoints", "content"), { recursive: true });
    writeFileSync(
      join(dir, "config", "policy.ts"),
      'export const CONTENT_MATCHES = ["https://www.youtube.com/*"] as const;\n',
    );
    const entry = join(dir, "entrypoints", "content", "index.tsx");
    const code = [
      'import { CONTENT_MATCHES } from "../../config/policy";',
      "export default defineContentScript({",
      '  matches: [...CONTENT_MATCHES, "https://music.youtube.com/*"],',
      "  main() {}",
      "});",
    ].join("\n");
    writeFileSync(entry, code);

    const meta = await extractContentScriptMeta(entry, code);
    expect(meta.matches).toEqual(["https://www.youtube.com/*", "https://music.youtube.com/*"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isBundlerOnlyWar returns true only for CRXJS/bundler chunk WAR entries", () => {
  expect(
    isBundlerOnlyWar({
      web_accessible_resources: [
        { matches: ["<all_urls>"], resources: ["assets/client-catbfy2M.js", "assets/main.tsx-DgAKUIXk.js"] },
      ],
    }),
  ).toBe(true);
  expect(
    isBundlerOnlyWar({
      web_accessible_resources: [
        { matches: ["<all_urls>"], resources: ["icons/icon-128.png"] },
      ],
    }),
  ).toBe(false);
  expect(isBundlerOnlyWar({})).toBe(false);
});
