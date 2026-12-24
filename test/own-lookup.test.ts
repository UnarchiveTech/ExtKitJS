import { expect, test } from "bun:test";
import { auditExtension } from "../src/quality";
import { enrichFinding } from "../src/build/checks";
import { analyzeContentSize } from "../src/build/size";
import { own } from "../src/util/own";
import { installWarnings } from "../src/quality/release-diff";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INHERITED = ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"];

test("own finds a table's own keys and nothing inherited", () => {
  expect(own({ a: "x" }, "a")).toBe("x");
  for (const k of INHERITED) expect(own({ a: "x" }, k)).toBeUndefined();
});

test("a permission named like an inherited property is an unknown permission, not a function", () => {
  for (const k of INHERITED) {
    const w = installWarnings({ permissions: [k] });
    expect(w).toEqual([`May show a warning for "${k}"`]);
  }
});

test("a finding code named like an inherited property gets no guide", () => {
  for (const k of INHERITED) {
    const f = enrichFinding({ level: "warn", code: k, message: "m" });
    expect(f.rule).toBeUndefined();
    expect(f.fix).toBeUndefined();
  }
});

test("a bundled package named like an inherited property gets no lighter-option advice", () => {
  const out = analyzeContentSize({
    outDir: "/nonexistent",
    manifest: { content_scripts: [{ matches: ["https://a.com/*"], js: ["c.js"] }] },
    outputs: INHERITED.map(() => ({ file: "c.js", bytes: 50_000, inputs: {} })).slice(0, 1).map((o) => ({ ...o, inputs: Object.fromEntries(INHERITED.map((k) => [`node_modules/${k}/i.js`, 40_000])) })),
  });
  expect(out.filter((f) => f.code === "HEAVY_DEPENDENCY")).toEqual([]);
});

test("the audit does not treat a declared permission named toString as a known API", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-own-"));
  try {
    await mkdir(join(dir, "entrypoints"), { recursive: true });
    await Bun.write(join(dir, "extkit.config.json"), JSON.stringify({ manifest: { name: "O", version: "1.0.0", description: "d", permissions: ["toString", "constructor"] } }));
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default () => {};\n");
    const report = await auditExtension(dir, { browser: "chrome" });
    expect(report.unusedDeclaredPermissions).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
