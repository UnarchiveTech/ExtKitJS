import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension } from "../src";
import { analyzeApiUsage, declaredPermissionUsed, permissionForApi, permissionSatisfied, scriptCodeOf } from "../src/quality/permission-usage";

async function audit(files: Record<string, string>, permissions: string[] = ["storage"], browser = "chrome") {
  const dir = await mkdtemp(join(tmpdir(), "extkit-permfp-"));
  try {
    await Bun.write(join(dir, "extkit.config.jsonc"), JSON.stringify({ browser, manifest: { permissions } }));
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default { main() {} };\n");
    for (const [name, text] of Object.entries(files)) await Bun.write(join(dir, name), text);
    const report = await auditExtension(dir);
    return report.findings.filter((f) => /MISSING_PERMISSION/.test(f.code)).map((f) => `${f.level}:${f.code}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("tests, mocks, stories and type files are not part of the extension", async () => {
  const mock = `chrome.cookies.getAll = () => {};\n`;
  expect(await audit({ "entrypoints/a.test.ts": mock, "entrypoints/__mocks__/chrome.ts": mock, "entrypoints/x.stories.tsx": mock, "entrypoints/t.d.ts": "declare const x: 1;\n" })).toEqual([]);
  expect(await audit({ "entrypoints/real.ts": mock })).toEqual(["error:MISSING_PERMISSION"]);
});

test("a feature check does not need the permission, a call does", async () => {
  expect(await audit({ "entrypoints/g.ts": `if (typeof chrome.sidePanel !== "undefined") {}\nconst ok = !!chrome.sidePanel;\nchrome.offscreen?.hasDocument;\n` })).toEqual([
    "warn:MAYBE_MISSING_PERMISSION",
    "warn:MAYBE_MISSING_PERMISSION",
  ]);
  expect(await audit({ "entrypoints/g.ts": `if (chrome.sidePanel) chrome.sidePanel.open({ windowId: 1 });\n` })).toEqual(["error:MISSING_PERMISSION"]);
  // A call inside a condition is still a call.
  expect(await audit({ "entrypoints/g.ts": `if (chrome.cookies.getAll({})) {}\n` })).toEqual(["error:MISSING_PERMISSION"]);
});

test("a .js file with JSX is read, and a file that cannot be read never stops the build", async () => {
  expect(await audit({ "entrypoints/ui.js": `export const A = () => <div onClick={() => chrome.tabs.group({})} />;\n` })).toEqual([]);
  expect(await audit({ "entrypoints/broken.ts": `chrome.cookies.get({}); let x = ;\n` })).toEqual(["warn:MAYBE_MISSING_PERMISSION"]);
});

test("names that need no permission, or an equivalent one, are accepted", async () => {
  expect(await audit({ "entrypoints/m.ts": `chrome.management.getSelf(); chrome.tabs.executeScript(1, {}); chrome.tabs.insertCSS(1, {});\n` })).toEqual([]);
  expect(await audit({ "entrypoints/d.ts": `chrome.declarativeNetRequest.updateDynamicRules({});\n` }, ["declarativeNetRequestWithHostAccess"])).toEqual([]);
  expect(await audit({ "entrypoints/c.ts": `browser.menus.create({});\n` }, ["contextMenus"], "firefox")).toEqual([]);
});

test("a local chrome or browser is not the extension API; aliases through expressions are", () => {
  const kinds = (code: string) => analyzeApiUsage("a.ts", code).uses.map((u) => permissionForApi(u.path)).filter(Boolean);
  expect(kinds(`function f(browser: any) { return browser.cookies.getAll({}); }`)).toEqual([]);
  expect(kinds(`const chrome = { history: 1 }; chrome.history;`)).toEqual([]);
  expect(kinds(`const api = typeof browser !== "undefined" ? browser : chrome; api.cookies.get({});`)).toEqual(["cookies"]);
  expect(kinds(`const b = globalThis.browser ?? chrome; b.history.search({});`)).toEqual(["history"]);
  expect(kinds(`let api; api = chrome; api.alarms.create("a", {});`)).toEqual(["alarms"]);
  expect(kinds(`const browser = globalThis.browser ?? chrome; browser.cookies.get({});`)).toEqual(["cookies"]);
});

test("permission aliases work both ways", () => {
  expect(permissionSatisfied("declarativeNetRequest", ["declarativeNetRequestFeedback"])).toBe(true);
  expect(permissionSatisfied("menus", ["contextMenus"])).toBe(true);
  expect(permissionSatisfied("cookies", ["history"])).toBe(false);
  expect(declaredPermissionUsed("contextMenus", new Set(["menus"]))).toBe(true);
  expect(declaredPermissionUsed("declarativeNetRequestWithHostAccess", new Set(["declarativeNetRequest"]))).toBe(true);
  expect(declaredPermissionUsed("alarms", new Set(["menus"]))).toBe(false);
});

test("code inside .vue, .svelte and .astro files is read; markup is not", async () => {
  const vue = `<template><p>chrome.cookies.getAll in text</p></template>\n<script setup lang="ts">\nchrome.history.search({ text: "" });\n</script>\n`;
  expect(await audit({ "entrypoints/p.vue": vue })).toEqual(["error:MISSING_PERMISSION"]);
  expect(await audit({ "entrypoints/p.vue": `<template><p>chrome.cookies.getAll</p></template>` })).toEqual([]);
  expect(await audit({ "entrypoints/p.svelte": `<script>\n  chrome.alarms.create("a", {});\n</script>\n<p>hi</p>` })).toEqual(["error:MISSING_PERMISSION"]);
  expect(await audit({ "entrypoints/p.astro": `---\nchrome.bookmarks.getTree();\n---\n<p/>` })).toEqual(["error:MISSING_PERMISSION"]);
  expect(await audit({ "entrypoints/c.cjs": `chrome.cookies.getAll({});` })).toEqual(["error:MISSING_PERMISSION"]);
});

test("scriptCodeOf keeps line numbers", () => {
  const out = scriptCodeOf("a.vue", "<template>\n</template>\n<script>\nlet x;\n</script>\n");
  expect(out.split("\n").map((l) => l.trim())).toEqual(["", "", "", "let x;", "", ""]);
  expect(scriptCodeOf("a.ts", "<script>x</script>")).toBe("<script>x</script>");
});

test("a build output inside the source folder is not scanned as source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-permout-"));
  try {
    await Bun.write(join(dir, "extkit.config.jsonc"), JSON.stringify({ outDir: "out-build/chrome-mv3", manifest: { permissions: ["storage"] } }));
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default { main() {} };\n");
    // Minified output that mentions an API: it is generated code, so it must not ask for a permission.
    await Bun.write(join(dir, "out-build", "chrome-mv3", "background.js"), "chrome.cookies.getAll({});\n");
    const report = await auditExtension(dir);
    expect(report.findings.filter((f) => /MISSING_PERMISSION/.test(f.code))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("listing a tab's frames with the relay needs webNavigation; sending to one known frame does not", async () => {
  const listing = `import { createRelayClient } from "extkitjs";\nconst r = createRelayClient<any>();\nawait r.toFrames(1).ping();\n`;
  const one = `import { createRelayClient } from "extkitjs";\nconst r = createRelayClient<any>();\nawait r.to({ tabId: 1, frameId: 0 }).ping();\n`;
  expect(await audit({ "entrypoints/relay.ts": listing })).toEqual(["error:MISSING_PERMISSION"]);
  expect(await audit({ "entrypoints/relay.ts": listing }, ["storage", "webNavigation"])).toEqual([]);
  expect(await audit({ "entrypoints/relay.ts": one })).toEqual([]);
});
