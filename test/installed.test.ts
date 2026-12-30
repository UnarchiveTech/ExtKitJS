import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPackageInstalled, resolveInstalled } from "../src/util/installed";

const TMP = join(import.meta.dir, ".tmp-installed");
const pkg = (dir: string, name: string) => {
  mkdirSync(join(dir, "node_modules", name), { recursive: true });
  writeFileSync(join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "index.js" }));
  writeFileSync(join(dir, "node_modules", name, "index.js"), "module.exports = 1;\n");
};

beforeAll(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(join(TMP, "apps", "web", "src"), { recursive: true });
  mkdirSync(join(TMP, "lonely"), { recursive: true });
  pkg(TMP, "left-pad");
  pkg(TMP, "@scope/tool");
  pkg(join(TMP, "apps", "web"), "local-only");
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

test("finds packages in the project's node_modules and in parent folders (hoisted workspaces)", () => {
  expect(isPackageInstalled("local-only", join(TMP, "apps", "web", "src"))).toBe(true);
  expect(isPackageInstalled("left-pad", join(TMP, "apps", "web", "src"))).toBe(true);
  expect(isPackageInstalled("local-only", join(TMP, "lonely"))).toBe(false);
});

test("scoped packages and subpath specifiers are matched by their package name", () => {
  expect(isPackageInstalled("@scope/tool", TMP)).toBe(true);
  expect(isPackageInstalled("@scope/tool/sub/path", TMP)).toBe(true);
  expect(isPackageInstalled("@scope/other", TMP)).toBe(false);
  expect(isPackageInstalled("left-pad/lib/x", TMP)).toBe(true);
});

test("resolveInstalled resolves installed packages and refuses missing ones without consulting the registry", () => {
  expect(resolveInstalled("left-pad", TMP)).toContain(join("node_modules", "left-pad"));
  const started = performance.now();
  expect(() => resolveInstalled("definitely-not-a-real-package-xyz", join(TMP, "lonely"))).toThrow(/not installed in node_modules/);
  // Bun's own resolve with no node_modules takes ~200 ms (registry lookup); the guard is a few stat calls.
  expect(performance.now() - started).toBeLessThan(100);
});
