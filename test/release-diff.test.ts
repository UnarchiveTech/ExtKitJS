import { describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { auditExtension } from "../src/quality";
import { computeReleaseDiff, formatReleaseDiff, installWarnings } from "../src/quality/release-diff";

const base = { manifest_version: 3, version: "1.0.0", permissions: ["storage"], host_permissions: ["https://a.example.com/*"] };

describe("computeReleaseDiff", () => {
  test("no change", () => {
    const d = computeReleaseDiff(base, { ...base, version: "1.0.1" });
    expect(d.unchanged).toBe(true);
    expect(d.needsReapproval).toBe(false);
    expect(formatReleaseDiff(d)).toContain("no changes in permissions or hosts");
  });

  test("a removed permission and an added host: users see a new warning", () => {
    const d = computeReleaseDiff(base, { ...base, version: "1.1.0", permissions: [], host_permissions: ["https://a.example.com/*", "https://b.example.com/*"] });
    expect(d.permissions.removed).toEqual(["storage"]);
    expect(d.hosts.added).toEqual(["https://b.example.com/*"]);
    expect(d.warnings.added).toEqual(["Read and change your data on b.example.com"]);
    expect(d.needsReapproval).toBe(true);
    const text = formatReleaseDiff(d);
    expect(text).toContain("Permissions removed: storage");
    expect(text).toContain("+ Read and change your data on b.example.com");
    expect(text).toContain("turns the extension off");
  });

  test("a permission with no install warning updates silently", () => {
    const d = computeReleaseDiff(base, { ...base, version: "1.0.1", permissions: ["storage", "alarms"] });
    expect(d.needsReapproval).toBe(false);
    expect(formatReleaseDiff(d)).toContain("No new install warning");
  });

  test("tabs and all-sites hosts have their own warnings; all sites hides the specific ones", () => {
    expect(installWarnings({ permissions: ["tabs"] })).toEqual(["Read your browsing history"]);
    expect(installWarnings({ host_permissions: ["<all_urls>", "https://a.com/*"] })).toEqual(["Read and change all your data on all websites"]);
    const d = computeReleaseDiff(base, { ...base, version: "2.0.0", host_permissions: ["<all_urls>"] });
    expect(d.warnings.added).toEqual(["Read and change all your data on all websites"]);
    expect(d.warnings.removed).toEqual(["Read and change your data on a.example.com"]);
  });

  test("content script matches count as hosts; optional permissions never warn", () => {
    const d = computeReleaseDiff(base, { ...base, version: "1.0.1", optional_permissions: ["history"], content_scripts: [{ matches: ["https://c.example.com/*"] }] });
    expect(d.hosts.added).toEqual(["https://c.example.com/*"]);
    expect(d.optionalPermissions.added).toEqual(["history"]);
    expect(d.warnings.added).toEqual(["Read and change your data on c.example.com"]);
  });

  test("version must go up, compared by number not text", () => {
    expect(computeReleaseDiff(base, { ...base, version: "1.0.0" }).versionNotIncreased).toBe(true);
    expect(computeReleaseDiff({ ...base, version: "1.9.0" }, { ...base, version: "1.10.0" }).versionNotIncreased).toBe(false);
    expect(formatReleaseDiff(computeReleaseDiff(base, { ...base, version: "0.9" }))).toContain("will refuse the upload");
  });

  test("other changes a reviewer sees", () => {
    const d = computeReleaseDiff(base, { ...base, version: "1.0.1", content_security_policy: { extension_pages: "script-src 'self'" }, externally_connectable: { matches: ["https://x.com/*"] } });
    expect(d.other.join("|")).toContain("content_security_policy changed");
    expect(d.other.join("|")).toContain("externally_connectable");
    expect(d.unchanged).toBe(false);
  });
});

describe("audit with a previous manifest", () => {
  test("reports the diff and a NEW_INSTALL_WARNING finding", async () => {
    const dir = join(import.meta.dir, ".tmp-release-diff");
    await rm(dir, { recursive: true, force: true });
    await mkdir(join(dir, "entrypoints"), { recursive: true });
    try {
      await Bun.write(join(dir, "extkit.config.jsonc"), JSON.stringify({ manifest: { name: "R", version: "1.1.0", description: "d", host_permissions: ["https://new.example.com/*"] } }));
      await Bun.write(join(dir, "entrypoints", "background.ts"), "export default () => {};\n");
      await Bun.write(join(dir, "prev.json"), JSON.stringify({ manifest_version: 3, version: "1.0.0" }));
      const report = await auditExtension(dir, { prevManifestPath: join(dir, "prev.json") });
      expect(report.releaseDiff?.needsReapproval).toBe(true);
      expect(report.findings.some((f) => f.code === "NEW_INSTALL_WARNING")).toBe(true);
      const same = await auditExtension(dir, { prevManifestPath: join(dir, "prev.json"), manifestVersion: 3 });
      expect(same.releaseDiff?.hosts.added).toEqual(["https://new.example.com/*"]);
      const none = await auditExtension(dir);
      expect(none.releaseDiff).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
