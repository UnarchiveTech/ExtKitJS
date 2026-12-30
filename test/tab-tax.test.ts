import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeTabTax, estimateParseMs, formatTabTaxReport } from "../src/build/tab-tax";
import type { OutputInputs } from "../src/build/size";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "extkit-tab-tax-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Tab Tax Advisor", () => {
  test("ranks <all_urls> document_start content scripts above scoped popup pages", () => {
    const dir = makeDir();
    const contentOutputs: OutputInputs[] = [
      {
        file: "all.js",
        bytes: 60 * 1024,
        inputs: {
          "node_modules/lodash/lodash.js": 48 * 1024,
          "src/entrypoints/all.content.ts": 12 * 1024,
        },
        importers: { lodash: ["src/entrypoints/all.content.ts"] },
      },
      {
        file: "scoped.js",
        bytes: 12 * 1024,
        inputs: { "src/entrypoints/scoped.content.ts": 12 * 1024 },
      },
    ];
    const pageOutputs: OutputInputs[] = [
      {
        file: "popup.js",
        id: "popup.js",
        entryPoint: "entrypoints/popup.html",
        bytes: 80 * 1024,
        inputs: { "node_modules/react/index.js": 60 * 1024 },
        imports: ["shared.js"],
      },
      {
        file: "shared.js",
        id: "shared.js",
        bytes: 20 * 1024,
        inputs: { "src/shared.ts": 20 * 1024 },
        imports: [],
      },
    ];
    const manifest = {
      manifest_version: 3,
      name: "TaxTest",
      version: "1.0.0",
      content_scripts: [
        { matches: ["<all_urls>"], run_at: "document_start", all_frames: true, js: ["content-scripts/all.js"] },
        { matches: ["https://example.com/*"], run_at: "document_idle", js: ["content-scripts/scoped.js"] },
      ],
    };

    const report = analyzeTabTax({ outDir: dir, manifest, contentOutputs, pageOutputs });
    expect(report.surfaces.length).toBe(3);
    expect(report.surfaces[0]!.file).toBe("content-scripts/all.js");
    expect(report.surfaces[0]!.tier).toBe("critical");
    expect(report.surfaces[0]!.multiplier).toBe(12); // 4 (all_urls) * 2 (document_start) * 1.5 (all_frames)
    expect(report.surfaces[0]!.verdict).toContain('Move "lodash"');
    expect(report.surfaces[0]!.verdict).toContain("document_start");
    expect(report.surfaces[0]!.verdict).toContain("src/entrypoints/all.content.ts");
    expect(report.worstTier).toBe("critical");
    expect(report.pageBytes).toBe(100 * 1024);

    const formatted = formatTabTaxReport(report);
    expect(formatted).toContain("CRITICAL");
    expect(formatted).toContain("content-scripts/all.js");
    expect(formatted).toContain("heuristic");
  });

  test("reads built file sizes from disk when no metafiles are passed", async () => {
    const dir = makeDir();
    await Bun.write(join(dir, "content-scripts", "cs.js"), "x".repeat(20_480));
    await Bun.write(join(dir, "background.js"), "y".repeat(40_960));
    const report = analyzeTabTax({
      outDir: dir,
      manifest: {
        manifest_version: 3,
        name: "DiskOnly",
        version: "1.0.0",
        background: { service_worker: "background.js" },
        content_scripts: [{ matches: ["https://*.github.com/*"], js: ["content-scripts/cs.js"] }],
      },
    });
    expect(report.contentScriptBytes).toBe(20_480);
    expect(report.backgroundBytes).toBe(40_960);
    expect(estimateParseMs(20_480)).toBe(2);
    expect(report.surfaces.some((s) => s.kind === "background")).toBe(true);
  });

  test("handles empty manifests cleanly", () => {
    const report = analyzeTabTax({ outDir: makeDir(), manifest: { manifest_version: 3 } });
    expect(report.surfaces).toEqual([]);
    expect(report.worstTier).toBe("low");
    expect(formatTabTaxReport(report)).toContain("No JS surfaces found");
  });
});
