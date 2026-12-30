import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension } from "../src";
import { isBroadPattern, storeRiskFindings, type StoreRiskInput } from "../src/quality/store-risk";

function run(manifest: Record<string, unknown>, extra: Partial<StoreRiskInput> = {}) {
  return storeRiskFindings({
    manifest,
    contentMatches: [],
    detectedApis: new Set(),
    tabsUsedOnlyWithoutPermission: false,
    chromium: true,
    ...extra,
  });
}
const codes = (f: Array<{ code: string }>) => f.map((x) => x.code);

test("isBroadPattern matches patterns that cover every website", () => {
  for (const p of ["<all_urls>", "*://*/*", "https://*/*", "http://*/*"]) expect(isBroadPattern(p)).toBe(true);
  for (const p of ["https://example.com/*", "https://*.example.com/*", "file:///*"]) expect(isBroadPattern(p)).toBe(false);
});

test("a sensitive permission gets a warning, and says when no call needs it", () => {
  const f = run({ permissions: ["debugger", "history", "storage"] }, { detectedApis: new Set(["history"]) });
  const sensitive = f.filter((x) => x.code === "SENSITIVE_PERMISSION");
  expect(sensitive).toHaveLength(2);
  expect(sensitive.every((x) => x.level === "warn")).toBe(true);
  expect(sensitive.find((x) => x.message.includes('"debugger"'))?.message).toContain("no call that needs it was found");
  expect(sensitive.find((x) => x.message.includes('"history"'))?.message).not.toContain("no call that needs it");
});

test("optional permissions and ordinary ones are not reported as sensitive", () => {
  expect(codes(run({ permissions: ["storage", "alarms"], optional_permissions: ["cookies"] }))).not.toContain("SENSITIVE_PERMISSION");
});

test("broad host_permissions are reported once, and a broad content script alone is reported too", () => {
  const host = run({ host_permissions: ["<all_urls>"] }, { contentMatches: ["<all_urls>"] });
  expect(codes(host).filter((c) => c === "BROAD_HOST_ACCESS")).toHaveLength(1);
  expect(host.find((x) => x.code === "BROAD_HOST_ACCESS")?.message).toContain("host access");

  const content = run({ host_permissions: ["https://example.com/*"] }, { contentMatches: ["*://*/*"] });
  expect(content.find((x) => x.code === "BROAD_HOST_ACCESS")?.message).toContain("content script");

  expect(codes(run({ host_permissions: ["https://example.com/*"] }, { contentMatches: ["https://example.com/*"] }))).not.toContain("BROAD_HOST_ACCESS");
});

test("externally_connectable that any website can use is reported", () => {
  expect(codes(run({ externally_connectable: { matches: ["<all_urls>"] } }))).toContain("BROAD_EXTERNALLY_CONNECTABLE");
  expect(codes(run({ externally_connectable: { matches: ["https://example.com/*"], ids: ["abc"] } }))).not.toContain("BROAD_EXTERNALLY_CONNECTABLE");
});

test("the tabs permission is flagged only when the code never needs it", () => {
  expect(codes(run({ permissions: ["tabs"] }, { tabsUsedOnlyWithoutPermission: true }))).toContain("TABS_PERMISSION_NARROWER");
  expect(codes(run({ permissions: ["tabs"] }, { tabsUsedOnlyWithoutPermission: false }))).not.toContain("TABS_PERMISSION_NARROWER");
  expect(codes(run({ permissions: ["storage"] }, { tabsUsedOnlyWithoutPermission: true }))).not.toContain("TABS_PERMISSION_NARROWER");
});

test("a 128 px icon is required when icons are listed for a Chromium store, and not checked for other browsers", () => {
  expect(codes(run({ icons: { "16": "a.png", "48": "b.png" } }))).toContain("MISSING_ICON_128");
  expect(codes(run({ icons: { "128": "c.png" } }))).not.toContain("MISSING_ICON_128");
  expect(codes(run({ icons: { "16": "a.png" } }, { chromium: false }))).not.toContain("MISSING_ICON_128");
  // No icons at all is not reported: a module may add them, and `action.default_icon` is another source.
  expect(codes(run({}))).not.toContain("MISSING_ICON_128");
});

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

test("extkit audit reports the new findings for a real project", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-store-risk-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "R", version: "1.0.0", permissions: ["debugger", "tabs"], host_permissions: ["<all_urls>"], icons: { "16": "i.png" } } };\n`,
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `chrome.tabs.query({}, () => {});\n`);
  const { findings } = await auditExtension(root, { browser: "chrome" });
  const found = codes(findings);
  expect(found).toContain("SENSITIVE_PERMISSION");
  expect(found).toContain("BROAD_HOST_ACCESS");
  expect(found).toContain("TABS_PERMISSION_NARROWER");
  expect(found).toContain("MISSING_ICON_128");
});
