// The Firefox source archive carries the dependencies a reviewer cannot install, and its package.json uses them.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { createSubmissionBundle, readZipEntry, zipDirectory } from "../src/publish/pack";
import { collectSourcePackages, findInstalledPackage, tarballName, withPackageOverrides } from "../src/publish/source-packages";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-srcpkg-"));
  dirs.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", dependencies: { "@acme/private": "^2.1.0", left: "1.0.0" } }));
  await Bun.write(join(root, "bun.lock"), "lock");
  await Bun.write(join(root, "extkit.config.ts"), `export default { manifest: { name: "App", version: "1.0.0", description: "An app", browser_specific_settings: { gecko: { id: "app@extkit.test", data_collection_permissions: { required: ["none"] } } } } };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), "<!doctype html><title>p</title><p>hi</p>\n");
  await Bun.write(join(root, "src", "main.ts"), "export {};\n");
  await Bun.write(join(root, "node_modules", "@acme", "private", "package.json"), JSON.stringify({ name: "@acme/private", version: "2.1.3" }));
  return root;
}

const fakePack = (calls: string[]) => async (pkg: { name: string; version: string }, dest: string) => {
  calls.push(`${pkg.name}@${pkg.version}`);
  const file = join(dest, tarballName(pkg.name, pkg.version));
  await Bun.write(file, `tgz of ${pkg.name}`);
  return file;
};

test("an installed package is found by name, with its version, and a missing one says to install", async () => {
  const root = await project();
  expect(findInstalledPackage(root, "@acme/private")).toMatchObject({ name: "@acme/private", version: "2.1.3", linked: false });
  expect(() => findInstalledPackage(root, "nope")).toThrow("not installed");
});

test("the tarball is named as npm names it", () => {
  expect(tarballName("@acme/private", "2.1.3")).toBe("acme-private-2.1.3.tgz");
  expect(tarballName("left", "1.0.0")).toBe("left-1.0.0.tgz");
});

test("package.json gets an override and the direct dependency points at the file; other fields stay", () => {
  const out = JSON.parse(
    withPackageOverrides(JSON.stringify({ name: "a", overrides: { x: "1" }, dependencies: { p: "^1", q: "2" } }), { p: "downloaded-packages/p-1.tgz" }),
  );
  expect(out.overrides).toEqual({ x: "1", p: "file:./downloaded-packages/p-1.tgz" });
  expect(out.dependencies).toEqual({ p: "file:./downloaded-packages/p-1.tgz", q: "2" });
});

test("nothing listed means nothing changes", async () => {
  expect(await collectSourcePackages("/does/not/matter", [])).toEqual({ files: {}, packages: [] });
});

test("the submission bundle's source archive holds the packed package, the changed package.json and no lockfile; the project is untouched", async () => {
  const root = await project();
  const built = await buildExtension(root, { browser: "firefox" });
  const archive = join(root, "app.xpi");
  await zipDirectory(built.outDir, archive);
  const calls: string[] = [];
  const bundle = await createSubmissionBundle({
    rootDir: root,
    archivePath: archive,
    browser: "firefox",
    outDir: join(root, "bundle"),
    sourcePackages: ["@acme/private", "@acme/private"],
    packPackage: fakePack(calls),
  });
  expect(calls).toEqual(["@acme/private@2.1.3"]);
  const source = bundle.sourceArchivePath!;
  const tgz = await readZipEntry(source, "downloaded-packages/acme-private-2.1.3.tgz");
  expect(new TextDecoder().decode(tgz!)).toBe("tgz of @acme/private");
  const pkg = JSON.parse(new TextDecoder().decode((await readZipEntry(source, "package.json"))!));
  expect(pkg.overrides["@acme/private"]).toBe("file:./downloaded-packages/acme-private-2.1.3.tgz");
  expect(pkg.dependencies["@acme/private"]).toBe("file:./downloaded-packages/acme-private-2.1.3.tgz");
  expect(await readZipEntry(source, "bun.lock")).toBeNull();
  expect(await readZipEntry(source, "src/main.ts")).not.toBeNull();
  expect(JSON.parse(await Bun.file(join(root, "package.json")).text()).dependencies["@acme/private"]).toBe("^2.1.0");
  expect(await Bun.file(join(root, "bundle", "BUILD_INSTRUCTIONS.md")).text()).toContain("@acme/private@2.1.3");
  expect(JSON.parse(await Bun.file(bundle.manifestSummaryPath).text()).sourcePackages).toEqual([
    { name: "@acme/private", version: "2.1.3", file: "downloaded-packages/acme-private-2.1.3.tgz" },
  ]);
});

test("without sourcePackages the source archive keeps the lockfile and package.json as they are", async () => {
  const root = await project();
  const built = await buildExtension(root, { browser: "firefox" });
  const archive = join(root, "app.xpi");
  await zipDirectory(built.outDir, archive);
  const bundle = await createSubmissionBundle({ rootDir: root, archivePath: archive, browser: "firefox", outDir: join(root, "bundle") });
  expect(await readZipEntry(bundle.sourceArchivePath!, "bun.lock")).not.toBeNull();
  expect(JSON.parse(new TextDecoder().decode((await readZipEntry(bundle.sourceArchivePath!, "package.json"))!)).overrides).toBeUndefined();
});

test("a linked (workspace) package is packed for real with `bun pm pack`", async () => {
  const root = await project();
  const lib = await mkdtemp(join(tmpdir(), "extkit-srclib-"));
  dirs.push(lib);
  await Bun.write(join(lib, "package.json"), JSON.stringify({ name: "wslib", version: "0.4.0", main: "index.js" }));
  await Bun.write(join(lib, "index.js"), "module.exports = 1;\n");
  await mkdir(join(root, "node_modules"), { recursive: true });
  await symlink(lib, join(root, "node_modules", "wslib"), "junction");
  expect(findInstalledPackage(root, "wslib").linked).toBe(true);
  const out = await collectSourcePackages(root, ["wslib"]);
  const tgz = out.files["downloaded-packages/wslib-0.4.0.tgz"] as Uint8Array;
  expect(tgz.length).toBeGreaterThan(50);
  expect(tgz[0]).toBe(0x1f); // gzip
});
