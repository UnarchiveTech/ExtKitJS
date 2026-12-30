import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CSP_TRAP_INIT_SCRIPT,
  formatCspViolation,
  parseCspViolationFromText,
} from "../src/quality/csp-trap";
import { rehearseUpgrade, unpackArchiveToTempDir } from "../src/quality/rehearsal";
import { zipDirectory } from "../src/publish/pack";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "extkit-csp-upg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CSP trap helpers", () => {
  test("parses Chrome Content Security Policy errors into structured violations", () => {
    const v = parseCspViolationFromText(
      `Refused to execute inline script because it violates the following Content Security Policy directive: "script-src 'self'".`,
      "popup",
      { url: "chrome-extension://abc/popup.html", lineNumber: 12, columnNumber: 4 },
    );
    expect(v).toBeDefined();
    expect(v!.violatedDirective).toBe("script-src 'self'");
    expect(v!.context).toBe("popup");
    expect(formatCspViolation(v!)).toContain('CSP(popup): violated "script-src \'self\'"');
    expect(formatCspViolation(v!)).toContain("popup.html:12:4");
  });

  test("extracts blocked URI from remote script violations", () => {
    const v = parseCspViolationFromText(
      `Refused to load the script 'https://evil.example.com/x.js' because it violates the following Content Security Policy directive: "script-src 'self'".`,
      "background",
    );
    expect(v).toBeDefined();
    expect(v!.blockedURI).toBe("https://evil.example.com/x.js");
  });

  test("ignores non-CSP console messages", () => {
    expect(parseCspViolationFromText("User clicked Save button", "popup")).toBeUndefined();
  });

  test("CSP_TRAP_INIT_SCRIPT is valid JavaScript", () => {
    const transpiler = new Bun.Transpiler({ loader: "js" });
    expect(() => transpiler.transformSync(CSP_TRAP_INIT_SCRIPT)).not.toThrow();
  });
});

describe("rehearseUpgrade with .zip archive and Chrome warning detection", () => {
  test("unpacks a previous .zip archive, detects new install warnings, and enforces failOnNewWarning", async () => {
    const prevDir = makeDir();
    const nextDir = makeDir();
    const zipDir = makeDir();

    await Bun.write(
      join(prevDir, "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "UpgApp", version: "1.0.0", permissions: ["storage"] }),
    );
    await Bun.write(
      join(nextDir, "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "UpgApp", version: "2.0.0", permissions: ["storage", "tabs"] }),
    );

    const prevZip = join(zipDir, "prev-1.0.0.zip");
    await zipDirectory(prevDir, prevZip);

    // Non-strict: passes while surfacing wouldDisableExtension + addedWarnings
    const nonStrict = await rehearseUpgrade(prevZip, nextDir, {
      simulate: async () => ({ workerStarted: true, storageRetained: true }),
    });
    expect(nonStrict.passed).toBe(true);
    expect(nonStrict.wouldDisableExtension).toBe(true);
    expect(nonStrict.addedWarnings).toContain("Read your browsing history");
    expect(nonStrict.newPermissions).toEqual(["tabs"]);
    expect(nonStrict.versionNotIncreased).toBe(false);
    expect(nonStrict.summary.some((s) => s.includes("Would disable extension (re-approval): true"))).toBe(true);

    // Strict: fails because Chrome would disable the extension for existing users
    const strict = await rehearseUpgrade(prevZip, nextDir, {
      failOnNewWarning: true,
      simulate: async () => ({ workerStarted: true, storageRetained: true }),
    });
    expect(strict.passed).toBe(false);
    expect(strict.errors.some((e) => e.includes("would disable the extension"))).toBe(true);
  });

  test("flags versionNotIncreased when manifest version does not advance", async () => {
    const prevDir = makeDir();
    const nextDir = makeDir();
    await Bun.write(join(prevDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Same", version: "1.2.0" }));
    await Bun.write(join(nextDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Same", version: "1.2.0" }));

    const res = await rehearseUpgrade(prevDir, nextDir, {
      simulate: async () => ({ workerStarted: true, storageRetained: true }),
    });
    expect(res.versionNotIncreased).toBe(true);
    expect(res.summary.some((s) => s.includes("version is not higher"))).toBe(true);
  });

  test("unpackArchiveToTempDir extracts safe zip files cleanly", async () => {
    const src = makeDir();
    const out = makeDir();
    await Bun.write(join(src, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Safe", version: "1.0.0" }));
    const zip = join(out, "safe.zip");
    await zipDirectory(src, zip);

    const extracted = await unpackArchiveToTempDir(zip);
    tempDirs.push(extracted);
    const mf = (await Bun.file(join(extracted, "manifest.json")).json()) as { name: string };
    expect(mf.name).toBe("Safe");
  });
});
