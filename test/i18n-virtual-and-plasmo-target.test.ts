import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";
import { readPlasmoTargets } from "../src/compat/plasmo";

test("readPlasmoTargets ignores non-browser Parcel target keys like 'default'", () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-plasmo-targets-"));
  try {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", targets: { default: { optimize: true } } }),
    );
    expect(readPlasmoTargets(dir)).toBeUndefined();

    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "x", targets: { default: {}, "chrome-mv3": {}, "firefox-mv2": {} } }),
    );
    expect(readPlasmoTargets(dir)).toEqual(["chrome-mv3", "firefox-mv2"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build resolves WXT '#i18n' virtual module to ExtKit i18n runtime", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-hash-i18n-"));
  try {
    mkdirSync(join(dir, "entrypoints", "popup"), { recursive: true });
    writeFileSync(
      join(dir, "entrypoints", "popup", "main.ts"),
      'import { i18n } from "#i18n";\nconsole.log(typeof i18n.t);\n',
    );
    writeFileSync(
      join(dir, "entrypoints", "popup", "index.html"),
      '<!doctype html><html><head><title>t</title></head><body><script type="module" src="./main.ts"></script></body></html>\n',
    );
    writeFileSync(
      join(dir, "extkit.config.ts"),
      'export default { manifest: { name: "hash-i18n", version: "1.0.0", description: "test" } };\n',
    );

    const res = await buildExtension(dir);
    expect(res.outputs.some((o) => o.endsWith(".js"))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
