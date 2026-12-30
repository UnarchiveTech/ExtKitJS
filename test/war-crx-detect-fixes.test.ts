import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBundlerOnlyWar } from "../bench/case-study-lib";
import { detectSourceFramework, migrateCrxjsProject } from "../src/migrate/extensionjs-migrate";

test("isBundlerOnlyWar recognizes Plasmo hashed content CSS chunks as bundler-generated", () => {
  expect(
    isBundlerOnlyWar({
      web_accessible_resources: [
        { matches: ["*://*.reddit.com/*"], resources: ["content.ee643520.css"] },
      ],
    }),
  ).toBe(true);
  expect(
    isBundlerOnlyWar({
      web_accessible_resources: [
        { matches: ["<all_urls>"], resources: ["content.css"] },
      ],
    }),
  ).toBe(false);
});

test("detectSourceFramework picks crxjs over folder-only wxt heuristic when src/entrypoints exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-detect-crx-"));
  try {
    mkdirSync(join(dir, "src", "entrypoints"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "crx-app", devDependencies: { "@crxjs/vite-plugin": "^2.0.0", vite: "^6.0.0" } }),
    );
    const res = detectSourceFramework(dir);
    expect(res.detected).toBe("crxjs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrateCrxjsProject discovers src/manifest.ts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-crx-manifest-ts-"));
  try {
    mkdirSync(join(dir, "src", "popup"), { recursive: true });
    writeFileSync(join(dir, "src", "popup", "index.html"), "<!doctype html><html><body>hi</body></html>\n");
    writeFileSync(
      join(dir, "src", "manifest.ts"),
      [
        "export default {",
        "  manifest_version: 3,",
        '  name: "Ghost Ext",',
        '  version: "1.0.0",',
        '  action: { default_popup: "src/popup/index.html" },',
        "};",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "ghost", devDependencies: { "@crxjs/vite-plugin": "^2.0.0", vite: "^5.0.0" } }),
    );

    await migrateCrxjsProject(dir, { dryRun: false });
    const cfg = readFileSync(join(dir, "extkit.config.ts"), "utf8");
    expect(cfg).toContain('"name": "Ghost Ext"');
    expect(existsSync(join(dir, "entrypoints", "popup.html")) || existsSync(join(dir, "entrypoints", "popup", "index.html"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
