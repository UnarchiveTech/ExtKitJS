import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../src";
import { outFolderToIgnore } from "../src/quality/doctor";
import { addManifestPermissions } from "../src/quality/config-patch";
import { tsconfigMissesChromeTypes } from "../src/project/prepare";

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-doctorfix-"));
  for (const [name, text] of Object.entries(files)) await Bun.write(join(dir, name), text);
  return dir;
}

test("adding permissions keeps the config readable: comments, other objects and host_permissions are left alone", () => {
  const withComment = `export default { manifest: { permissions: [\n "storage", // for prefs\n ] } };`;
  const a = addManifestPermissions(withComment, ["tabs"])!;
  expect(a).toContain('permissions: ["tabs", ');
  expect(a).toContain('"storage", // for prefs');
  expect(() => new Bun.Transpiler({ loader: "ts" }).transformSync(a)).not.toThrow(); // still valid code
  // `manifest` has no permissions; another object does: the other one must not change.
  const wrong = `export default { manifest: { name: "x" }, webExt: { permissions: ["foo"] } };`;
  expect(addManifestPermissions(wrong, ["tabs"])).toBeUndefined();
  // host_permissions and optional_permissions are different keys.
  const hosts = `export default { manifest: { host_permissions: ["*://a/*"], optional_permissions: ["x"], permissions: ["storage"] } };`;
  const b = addManifestPermissions(hosts, ["tabs"])!;
  expect(b).toContain('permissions: ["storage", "tabs"]');
  expect(b).toContain('host_permissions: ["*://a/*"]');
  expect(addManifestPermissions(`export default { manifest: { permissions: [] } };`, ["a", "b"])).toContain('permissions: ["a", "b"]');
  expect(addManifestPermissions(`export default { manifest: { icons: { 16: "a.png" }, "permissions": ["x"] } };`, ["y"])).toContain('"permissions": ["x", "y"]');
  expect(addManifestPermissions("export default {};", ["tabs"])).toBeUndefined();
});

test("the output folder to ignore is never the folder that holds the source", () => {
  const base = { rootDir: "/p", srcDir: "/p/src", entrypointsDir: "/p/src/entrypoints", publicDir: "/p/public" };
  expect(outFolderToIgnore({ ...base, outDir: "/p/dist/chrome-mv3" })).toBe("dist");
  expect(outFolderToIgnore({ ...base, outDir: "/p/src/out" })).toBe("src/out");
  expect(outFolderToIgnore({ ...base, outDir: "/p/src/out/chrome-mv3" })).toBe("src/out");
  expect(outFolderToIgnore({ ...base, outDir: "/p/public/build" })).toBe("public/build");
  expect(outFolderToIgnore({ ...base, outDir: "/elsewhere/out" })).toBeNull();
});

test("doctor --fix leaves a folder that is not an extension project alone", async () => {
  const dir = await project({ "README.md": "x" });
  try {
    await mkdir(join(dir, ".git"));
    await runDoctor(dir, { fix: true } as never).catch(() => undefined);
    expect(existsSync(join(dir, ".extkit"))).toBe(false);
    expect(existsSync(join(dir, ".gitignore"))).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("doctor --fix keeps CRLF line endings, recognises **/ patterns, and a .gitignore that is a folder is its own warning", async () => {
  const dir = await project({
    "package.json": JSON.stringify({ name: "d", version: "1.0.0" }),
    "entrypoints/background.ts": "export default { main() {} };\n",
    ".gitignore": "node_modules/\r\n**/.extkit\r\n",
  });
  try {
    await mkdir(join(dir, ".git"));
    const report = await runDoctor(dir, { fix: true } as never);
    const text = await Bun.file(join(dir, ".gitignore")).text();
    expect(text).toContain("dist/\r\n");
    expect(text).not.toMatch(/(?<!\r)\n/); // no bare line feed
    expect(text.match(/\.extkit/g)!.length).toBe(1); // **/.extkit was recognised
    expect(report.checks.find((c) => c.name === "gitignore")?.fixed).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const dir2 = await project({ "package.json": JSON.stringify({ name: "d", version: "1.0.0" }), "entrypoints/background.ts": "export default { main() {} };\n" });
  try {
    await mkdir(join(dir2, ".gitignore"));
    const report = await runDoctor(dir2);
    const git = report.checks.find((c) => c.name === "gitignore");
    expect(git?.status).toBe("warn");
    expect(report.checks.find((c) => c.name === "project-config")?.status).not.toBe("fail");
  } finally {
    await rm(dir2, { recursive: true, force: true });
  }
});

test("a tsconfig with comments is judged like one without", async () => {
  const dir = await project({
    "tsconfig.json": `// my config\n{ "extends": "./.extkit/tsconfig.json", "include": ["src"], }\n`,
    "node_modules/@types/chrome/package.json": JSON.stringify({ name: "@types/chrome", version: "1.0.0" }),
  });
  try {
    expect(tsconfigMissesChromeTypes(dir)).toContain("tsconfig.json sets its own");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
