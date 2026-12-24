import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appStoreKeyFromEnv, appVersionFrom, exportOptionsPlist, publishSafari, timestampBuildNumber, type RunCommand } from "../src/publish/safari-publish";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function project(): Promise<{ loc: string; key: string }> {
  const loc = await mkdtemp(join(tmpdir(), "extkit-safari-pub-"));
  dirs.push(loc);
  await mkdir(join(loc, "My App", "My App.xcodeproj"), { recursive: true });
  const key = join(loc, "AuthKey_ABC123.p8");
  await Bun.write(key, "not a real key");
  return { loc, key };
}

const base = { developmentTeam: "TEAM123456", version: "1.2.3", buildNumber: "2612221030", platformName: "darwin" };
const fake = (codes: number[] = [0, 0]): { run: RunCommand; calls: string[][] } => {
  const calls: string[][] = [];
  let i = 0;
  return {
    calls,
    run: async (cmd) => {
      calls.push(cmd);
      const code = codes[i++] ?? 0;
      return { code, stdout: code ? "** ARCHIVE FAILED **" : "", stderr: code ? "error: No profiles for 'com.x.app' were found" : "" };
    },
  };
};

describe("helpers", () => {
  test("app versions Apple accepts, and ones it does not", () => {
    expect(appVersionFrom("1.2.3")).toBe("1.2.3");
    expect(appVersionFrom("1.2.3.4")).toBe("1.2.3");
    expect(appVersionFrom("2.0.0-beta.1")).toBe("2.0.0");
    expect(appVersionFrom("7")).toBe("7");
    expect(appVersionFrom("beta")).toBeUndefined();
  });

  test("the build number rises by the minute and is all digits", () => {
    expect(timestampBuildNumber(new Date(Date.UTC(2026, 11, 22, 10, 30)))).toBe("2612221030");
    expect(Number(timestampBuildNumber(new Date(Date.UTC(2026, 11, 22, 10, 31))))).toBeGreaterThan(2612221030);
  });

  test("the key comes from the environment, and only what is set", () => {
    expect(appStoreKeyFromEnv({ APPSTORE_API_KEY_ID: "K", APPSTORE_API_KEY_PATH: "/k.p8" })).toEqual({ keyId: "K", keyPath: "/k.p8" });
  });

  test("export options upload or export, with automatic signing for the team", () => {
    const up = exportOptionsPlist("T1", true);
    expect(up).toContain("<string>upload</string>");
    expect(up).toContain("<string>app-store-connect</string>");
    expect(up).toContain("<string>T1</string>");
    expect(exportOptionsPlist("T1", false)).toContain("<string>export</string>");
  });
});

describe("publishSafari", () => {
  test("archives, then exports with upload, using the API key for signing", async () => {
    const { loc, key } = await project();
    const f = fake();
    const res = await publishSafari({ ...base, projectLocation: loc, key: { keyId: "ABC123", issuerId: "ISS-1", keyPath: key }, run: f.run });
    expect(res).toMatchObject({ ok: true, stage: "uploaded", buildNumber: "2612221030" });
    expect(f.calls).toHaveLength(2);
    const [archive, exportCmd] = f.calls;
    expect(archive).toEqual(expect.arrayContaining(["archive", "-scheme", "My App (macOS)", "MARKETING_VERSION=1.2.3", "CURRENT_PROJECT_VERSION=2612221030", "DEVELOPMENT_TEAM=TEAM123456", "-allowProvisioningUpdates", "-authenticationKeyID", "ABC123", "-authenticationKeyIssuerID", "ISS-1", "-authenticationKeyPath", key]));
    expect(exportCmd).toEqual(expect.arrayContaining(["-exportArchive", "-exportOptionsPlist"]));
    expect(await Bun.file(join(loc, "archive", "ExportOptions.plist")).text()).toContain("<string>upload</string>");
    expect(res.message).toContain("App Review");
  });

  test("--ios archives the iOS scheme for a generic iOS device", async () => {
    const { loc, key } = await project();
    const f = fake();
    await publishSafari({ ...base, projectLocation: loc, platform: "ios", key: { keyId: "K", issuerId: "I", keyPath: key }, run: f.run });
    expect(f.calls[0]).toEqual(expect.arrayContaining(["My App (iOS)", "generic/platform=iOS"]));
  });

  test("noUpload exports a signed build and needs no API key", async () => {
    const { loc } = await project();
    const f = fake();
    const res = await publishSafari({ ...base, projectLocation: loc, noUpload: true, key: {}, run: f.run });
    expect(res).toMatchObject({ ok: true, stage: "exported" });
    expect(await Bun.file(join(loc, "archive", "ExportOptions.plist")).text()).toContain("<string>export</string>");
  });

  test("lists everything that is missing, by name, and runs nothing", async () => {
    const { loc } = await project();
    const f = fake();
    const res = await publishSafari({ ...base, developmentTeam: "", projectLocation: loc, key: {}, run: f.run });
    expect(res.stage).toBe("missing-input");
    expect(res.missing).toEqual(expect.arrayContaining([expect.stringContaining("developmentTeam"), "APPSTORE_API_KEY_ID", "APPSTORE_API_ISSUER_ID", "APPSTORE_API_KEY_PATH"]));
    expect(f.calls).toHaveLength(0);
  });

  test("a key path that does not exist is reported, and a bad version too", async () => {
    const { loc } = await project();
    const res = await publishSafari({ ...base, version: "beta", projectLocation: loc, key: { keyId: "K", issuerId: "I", keyPath: "/nope/key.p8" }, run: fake().run });
    expect(res.missing).toEqual(expect.arrayContaining([expect.stringContaining("/nope/key.p8"), expect.stringContaining("beta")]));
  });

  test("on Windows or Linux it says to use a macOS CI runner", async () => {
    const { loc, key } = await project();
    const f = fake();
    const res = await publishSafari({ ...base, platformName: "linux", projectLocation: loc, key: { keyId: "K", issuerId: "I", keyPath: key }, run: f.run });
    expect(res.stage).toBe("needs-macos");
    expect(res.message).toContain("macos-latest");
    expect(f.calls).toHaveLength(0);
  });

  test("no Xcode project means run extkit safari first", async () => {
    const empty = await mkdtemp(join(tmpdir(), "extkit-safari-pub-"));
    dirs.push(empty);
    const res = await publishSafari({ ...base, projectLocation: empty, noUpload: true, run: fake().run });
    expect(res).toMatchObject({ ok: false, stage: "no-project" });
    expect(res.message).toContain("extkit safari");
  });

  test("an archive failure shows Xcode's error and stops before exporting", async () => {
    const { loc } = await project();
    const f = fake([65]);
    const res = await publishSafari({ ...base, projectLocation: loc, noUpload: true, run: f.run });
    expect(res.stage).toBe("archive-error");
    expect(res.message).toContain("No profiles for");
    expect(f.calls).toHaveLength(1);
  });

  test("an export failure keeps the archive path", async () => {
    const { loc } = await project();
    const res = await publishSafari({ ...base, projectLocation: loc, noUpload: true, run: fake([0, 70]).run });
    expect(res.stage).toBe("export-error");
    expect(res.archivePath).toContain("My App.xcarchive");
  });

  test("a dry run returns the commands and runs none, even off macOS", async () => {
    const { loc } = await project();
    const f = fake();
    const res = await publishSafari({ ...base, platformName: "linux", projectLocation: loc, dryRun: true, key: { keyId: "K", issuerId: "I", keyPath: "/k.p8" }, run: f.run });
    expect(res).toMatchObject({ ok: true, stage: "validated" });
    expect(res.commands).toHaveLength(2);
    expect(f.calls).toHaveLength(0);
  });
});
