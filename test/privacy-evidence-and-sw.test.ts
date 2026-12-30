import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkPrivacyDrift,
  collectPrivacyEvidence,
  formatPermissionEvidence,
} from "../src/publish/privacy-evidence";
import { generateStoreListing } from "../src/publish/listing";
import { runSwTortureCheck } from "../src/testing/sw-torture";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "extkit-privacy-sw-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Privacy evidence & drift detection", () => {
  test("collects call-site evidence, external fetch origins, and sensitive APIs", async () => {
    const dir = makeDir();
    await Bun.write(
      join(dir, "entrypoints", "background.ts"),
      `export default defineBackground(() => {
        chrome.cookies.getAll({ domain: "example.com" });
        chrome.alarms.create("tick", { periodInMinutes: 1 });
        fetch("https://analytics.example.org/event");
        fetch("http://127.0.0.1:9999/local");
      });\n`,
    );

    const evidence = await collectPrivacyEvidence(dir);
    expect(evidence.byPermission.cookies?.length).toBeGreaterThan(0);
    expect(evidence.byPermission.alarms?.length).toBeGreaterThan(0);
    expect(evidence.sensitiveApis).toContain("cookies");
    expect(evidence.externalOrigins).toEqual(["https://analytics.example.org"]);
    expect(formatPermissionEvidence(evidence.byPermission.cookies)).toContain("entrypoints/background.ts");
  });

  test("flags drift when AMO data_collection_permissions declares none but code fetches externally or reads cookies", () => {
    const manifest = {
      browser_specific_settings: {
        gecko: { data_collection_permissions: { required: ["none"] } },
      },
    };
    const drift = checkPrivacyDrift(manifest, {
      byPermission: {},
      externalOrigins: ["https://telemetry.example.com"],
      sensitiveApis: ["cookies"],
    });
    expect(drift.declaresNone).toBe(true);
    expect(drift.drift).toBe(true);
    expect(drift.reasons.length).toBe(2);

    const clean = checkPrivacyDrift(manifest, {
      byPermission: {},
      externalOrigins: [],
      sensitiveApis: [],
    });
    expect(clean.drift).toBe(false);
  });

  test("generateStoreListing embeds source citations and privacy drift section", async () => {
    const dir = makeDir();
    await Bun.write(
      join(dir, "extkit.config.ts"),
      `export default {
        manifest: {
          name: "CitedApp",
          version: "1.0.0",
          description: "Shows evidence in listing",
          permissions: ["cookies", "storage"],
          browser_specific_settings: {
            gecko: { data_collection_permissions: { required: ["none"] } },
          },
        },
      };\n`,
    );
    await Bun.write(
      join(dir, "entrypoints", "background.ts"),
      `export default defineBackground(() => {
        chrome.cookies.get({ url: "https://example.com", name: "sid" });
        fetch("https://api.example.net/v1");
      });\n`,
    );

    const listing = await generateStoreListing(dir, { browser: "firefox" });
    expect(listing.privacyDrift?.drift).toBe(true);
    expect(listing.externalOrigins).toEqual(["https://api.example.net"]);
    expect(listing.permissions.find((p) => p.permission === "cookies")?.justification).toContain("entrypoints/background.ts");
    expect(listing.markdown).toContain("## Privacy & Data Collection Check");
    expect(listing.markdown).toContain("DRIFT DETECTED");
  });
});

describe("MV3 Service Worker sleep/wake torture helper", () => {
  test("skips cleanly on non-Chromium browsers", async () => {
    const dir = makeDir();
    const res = await runSwTortureCheck(dir, { browser: "firefox" });
    expect(res.passed).toBe(true);
    expect(res.killed).toBe(false);
    expect(res.errors[0]).toContain("Chromium browsers only");
  });
});
