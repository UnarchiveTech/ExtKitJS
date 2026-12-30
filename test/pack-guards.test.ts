import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSecretFile, readZipEntry, zipDirectory } from "../src/publish/pack";
import { chromePublishTarget } from "../src/publish/index";

async function withDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-pack-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("credential files are recognised, example files are not", () => {
  for (const name of [".env", ".env.local", ".env.production", ".npmrc", ".netrc", "key.pem", "id_rsa", "AuthKey_ABC123.p8", "cert.pfx", "sign.p12"]) {
    expect(isSecretFile(name)).toBe(true);
  }
  for (const name of [".env.example", ".env.sample", "id_rsa.pub", "environment.ts", "manifest.json", "AuthKey.md"]) {
    expect(isSecretFile(name)).toBe(false);
  }
});

test("an extension package refuses a credential file, but not one inside node_modules, and keeps a data file ending in .map", () =>
  withDir(async (dir) => {
    await Bun.write(join(dir, "manifest.json"), "{}");
    await Bun.write(join(dir, "node_modules/pkg/.env"), "X=1");
    await Bun.write(join(dir, "data/tiles.map"), "tiles");
    await Bun.write(join(dir, "a.js.map"), "{}");
    await Bun.write(join(dir, ".env.example"), "X=");
    const zip = join(dir, "out.zip");
    await zipDirectory(dir, zip);
    expect(await readZipEntry(zip, "data/tiles.map")).not.toBeNull();
    expect(await readZipEntry(zip, "a.js.map")).toBeNull();
    expect(await readZipEntry(zip, ".env.example")).not.toBeNull();
    expect(await readZipEntry(zip, "node_modules/pkg/.env")).toBeNull();
    await Bun.write(join(dir, ".npmrc"), "//registry:_authToken=abc");
    await expect(zipDirectory(dir, join(dir, "out2.zip"))).rejects.toThrow("Refusing to pack sensitive file");
  }));

test("a source archive leaves secrets out instead of failing", () =>
  withDir(async (dir) => {
    await Bun.write(join(dir, "src/a.ts"), "export {}");
    await Bun.write(join(dir, ".env"), "SECRET=1");
    await Bun.write(join(dir, ".npmrc"), "token");
    const zip = join(dir, "source.zip");
    await zipDirectory(dir, zip, { secrets: "skip" });
    expect(await readZipEntry(zip, "src/a.ts")).not.toBeNull();
    expect(await readZipEntry(zip, ".env")).toBeNull();
    expect(await readZipEntry(zip, ".npmrc")).toBeNull();
  }));

test("beta and unlisted go to testers only on Chrome; listed goes to everyone", () => {
  expect(chromePublishTarget("beta")).toBe("trustedTesters");
  expect(chromePublishTarget("unlisted")).toBe("trustedTesters");
  expect(chromePublishTarget("listed")).toBe("default");
  expect(chromePublishTarget(undefined)).toBe("default");
});

test("extkitjs exports its package.json, which create-extkitjs reads", async () => {
  const pkg = (await Bun.file(join(import.meta.dir, "..", "package.json")).json()) as { exports: Record<string, unknown> };
  expect(pkg.exports["./package.json"]).toBe("./package.json");
});
