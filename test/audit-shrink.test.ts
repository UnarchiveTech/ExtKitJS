import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension } from "../src";
import { removeFromPermissionsSource } from "../src/quality/shrink";
import { storeRiskFindings } from "../src/quality/store-risk";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function project(config: string, background = `console.log("bg");\n`, extra: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "extkit-shrink-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "extkit.config.ts"), config);
  await Bun.write(join(root, "entrypoints", "background.ts"), background);
  for (const [name, text] of Object.entries(extra)) await Bun.write(join(root, "entrypoints", name), text);
  return root;
}

const configWith = (permissions: string) =>
  `export default {\n  manifest: {\n    name: "S",\n    version: "1.0.0",\n    description: "d",\n    permissions: [${permissions}],\n  },\n};\n`;

test("removeFromPermissionsSource drops only the listed string literals", () => {
  const src = configWith(`"storage", "alarms", somePermission, 'tabs'`);
  const out = removeFromPermissionsSource(src, new Set(["alarms", "tabs"]))!;
  expect(out).toContain(`permissions: ["storage", somePermission]`);
  expect(out).not.toContain("alarms");
});

test("removeFromPermissionsSource gives up when the array has comments or does not exist", () => {
  expect(removeFromPermissionsSource(configWith(`"alarms", // keep\n "tabs"`), new Set(["alarms"]))).toBeUndefined();
  expect(removeFromPermissionsSource(`export default { manifest: { name: "x" } };`, new Set(["alarms"]))).toBeUndefined();
});

test("--shrink alone only previews, and changes nothing", async () => {
  const root = await project(configWith(`"storage", "alarms"`), `chrome.storage.local.get("a");\n`);
  const before = await Bun.file(join(root, "extkit.config.ts")).text();
  const report = await auditExtension(root, { browser: "chrome", shrink: true });
  const preview = report.findings.find((f) => f.code === "SHRINK_PREVIEW");
  expect(preview?.message).toContain('"alarms"');
  expect(preview?.message).not.toContain('"storage"');
  expect(report.removedPermissions).toBeUndefined();
  expect(await Bun.file(join(root, "extkit.config.ts")).text()).toBe(before);
});

test("--fix --shrink removes the unused permission from the config", async () => {
  const root = await project(configWith(`"storage", "alarms"`), `chrome.storage.local.get("a");\n`);
  const report = await auditExtension(root, { browser: "chrome", shrink: true, fix: true });
  expect(report.removedPermissions).toEqual(["alarms"]);
  const text = await Bun.file(join(root, "extkit.config.ts")).text();
  expect(text).toContain('"storage"');
  expect(text).not.toContain("alarms");
});

test("--shrink keeps storage when the project uses the extkitjs storage wrapper", async () => {
  const root = await project(configWith(`"storage"`), `import { storage } from "extkitjs/storage";\nconsole.log(storage);\n`);
  const report = await auditExtension(root, { browser: "chrome", shrink: true, fix: true });
  expect(report.removedPermissions).toBeUndefined();
  expect(report.findings.some((f) => f.code === "SHRINK_NOTHING")).toBe(true);
  expect(await Bun.file(join(root, "extkit.config.ts")).text()).toContain('"storage"');
});

test("--shrink says to edit by hand when the config array has comments", async () => {
  const root = await project(configWith(`"alarms", // why\n "storage"`), `chrome.storage.local.get("a");\n`);
  const report = await auditExtension(root, { browser: "chrome", shrink: true, fix: true });
  expect(report.removedPermissions).toBeUndefined();
  expect(report.findings.some((f) => f.code === "AUDIT_FIX_MANUAL" && f.message.includes("alarms"))).toBe(true);
  expect(await Bun.file(join(root, "extkit.config.ts")).text()).toContain("alarms");
});

test("an MV2 manifest that lists <all_urls> under permissions gets the broad access warning", () => {
  const f = storeRiskFindings({
    manifest: { manifest_version: 2, permissions: ["<all_urls>", "storage"] },
    contentMatches: [],
    detectedApis: new Set(),
    tabsUsedOnlyWithoutPermission: false,
    chromium: true,
  });
  expect(f.map((x) => x.code)).toContain("BROAD_HOST_ACCESS");
});
