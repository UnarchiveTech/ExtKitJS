import { expect, test } from "bun:test";
import { createAnsi } from "../src/cli/ui";
import { formatCompatMatrix, getCompatibilityMatrix } from "../src";

const byId = (id: string) => getCompatibilityMatrix({ target: id }).adapters.find((a) => a.id === id)!;

test("the vendor-gated and HarmonyOS targets say how well their support is known", () => {
  expect(byId("chrome").evidence?.level).toBe("tested");
  expect(byId("firefox").evidence?.level).toBe("tested");
  // Huawei's own pages cover both Windows and HarmonyOS PC.
  expect(byId("huawei-desktop").evidence?.level).toBe("documented");
  expect(byId("huawei-desktop").evidence?.byPlatform).toBeUndefined();
  expect(byId("huawei-desktop").evidence?.sources).toContain("https://consumer.huawei.com/cn/support/content/zh-cn16082289/");
  expect(byId("samsung-android").evidence?.level).toBe("documented");
  for (const id of ["huawei-mobile", "uc-harmonyos", "qq-harmonyos"]) expect(byId(id).evidence?.level).toBe("unverified");
});

test("every evidence entry has a date, a summary, and https sources", () => {
  for (const a of getCompatibilityMatrix().adapters) {
    if (!a.evidence) continue;
    expect(a.evidence.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(a.evidence.summary.length).toBeGreaterThan(10);
    for (const src of a.evidence.sources ?? []) expect(src).toMatch(/^https:\/\//);
    // Anything above "unverified" must point at what it rests on.
    if (a.evidence.level === "documented" || a.evidence.level === "reported") expect(a.evidence.sources?.length).toBeGreaterThan(0);
  }
});

test("the text matrix shows the evidence level, and Huawei notes no longer claim an unconfirmed developer mode", () => {
  const text = formatCompatMatrix(getCompatibilityMatrix(), createAnsi(false));
  expect(text).toContain("evidence: documented (checked 2026-12-24)");
  expect(byId("huawei-desktop").notes).not.toContain("supports unpacked/CRX developer mode");
});

test("Ladybird is listed as an experimental, documented target with its known limits", () => {
  const ladybird = byId("ladybird");
  expect(ladybird.tier).toBe(3);
  expect(ladybird.evidence?.level).toBe("documented");
  expect(ladybird.manifestVersions).toEqual([3, 2]);
  expect(ladybird.packageFormats).toContain("xpi");
  expect(ladybird.notes).toContain("service worker");
  expect(ladybird.capabilities.deviceInstall).toBe("unsupported");
});
