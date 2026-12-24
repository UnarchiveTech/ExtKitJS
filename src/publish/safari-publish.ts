// `extkit publish --target safari`: archive the converted Xcode project, then export it to App Store Connect.
// Needs macOS with Xcode. Signing uses an App Store Connect API key, so no certificate or provisioning profile has to
// be set up by hand and the same command runs on a CI Mac. App Review is a separate, manual step in App Store Connect.
import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { basename, join } from "node:path";

export interface AppStoreConnectKey {
  /** The key's ID, shown next to it in App Store Connect > Users and Access > Integrations. */
  keyId: string;
  /** The issuer ID shown at the top of that page. */
  issuerId: string;
  /** Path to the downloaded `AuthKey_<id>.p8` file. */
  keyPath: string;
}

export interface SafariPublishOptions {
  /** Where `extkit safari` wrote the Xcode project (contains `<App>/<App>.xcodeproj`). */
  projectLocation: string;
  /** The Apple Developer team ID (ten characters). */
  developmentTeam: string;
  /** The extension's `version`; becomes the app's marketing version. */
  version: string;
  /** Build number App Store Connect requires to rise on every upload. Defaults to a timestamp. */
  buildNumber?: string;
  platform?: "macos" | "ios";
  /** Export a signed `.pkg`/`.ipa` and stop, instead of uploading it. */
  noUpload?: boolean;
  /** Report the commands and what is missing without running them. */
  dryRun?: boolean;
  key?: Partial<AppStoreConnectKey>;
  /** Replaced in tests. */
  run?: RunCommand;
  /** Replaced in tests; defaults to `process.platform`. */
  platformName?: string;
}

export type RunCommand = (cmd: string[], cwd?: string) => Promise<{ code: number | undefined; stdout: string; stderr: string }>;

export interface SafariPublishResult {
  ok: boolean;
  stage: "needs-macos" | "missing-input" | "no-project" | "archive-error" | "export-error" | "validated" | "exported" | "uploaded";
  message: string;
  /** What is missing, by name, when `stage` is `missing-input`. */
  missing?: string[];
  archivePath?: string;
  exportPath?: string;
  buildNumber?: string;
  commands?: string[][];
}

const defaultRun: RunCommand = async (cmd, cwd) => {
  const p = Bun.spawn(cmd, { ...(cwd ? { cwd } : {}), stdout: "pipe", stderr: "pipe", env: process.env });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
};

/** The key from `APPSTORE_API_KEY_ID`, `APPSTORE_API_ISSUER_ID` and `APPSTORE_API_KEY_PATH`. */
export function appStoreKeyFromEnv(env: Record<string, string | undefined> = process.env): Partial<AppStoreConnectKey> {
  return {
    ...(env.APPSTORE_API_KEY_ID ? { keyId: env.APPSTORE_API_KEY_ID } : {}),
    ...(env.APPSTORE_API_ISSUER_ID ? { issuerId: env.APPSTORE_API_ISSUER_ID } : {}),
    ...(env.APPSTORE_API_KEY_PATH ? { keyPath: env.APPSTORE_API_KEY_PATH } : {}),
  };
}

/** `YYMMDDHHmm` in UTC: rises with every minute, and fits the integer App Store Connect compares. */
export function timestampBuildNumber(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(now.getUTCFullYear() % 100)}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}`;
}

/** Apple accepts `1`, `1.2` or `1.2.3` as an app version, not `1.2.3.4` or a suffix. */
export function appVersionFrom(manifestVersion: string): string | undefined {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(manifestVersion);
  if (!m) return undefined;
  return [m[1], m[2], m[3]].filter((x) => x !== undefined).join(".");
}

/** The export options: automatic signing for the team, and upload straight to App Store Connect unless told not to. */
export function exportOptionsPlist(team: string, upload: boolean): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>teamID</key>
  <string>${team}</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>destination</key>
  <string>${upload ? "upload" : "export"}</string>
  <key>uploadSymbols</key>
  <true/>
</dict>
</plist>
`;
}

async function findXcodeproj(dir: string): Promise<string | undefined> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) if (e.name.endsWith(".xcodeproj")) return join(dir, e.name);
  for (const e of entries) {
    if (e.isDirectory() && e.name !== "build" && e.name !== "archive") {
      const hit = await findXcodeproj(join(dir, e.name));
      if (hit) return hit;
    }
  }
  return undefined;
}

/** The last lines of Xcode's output that say what failed. */
function xcodeErrors(out: string, err: string): string {
  const lines = `${out}\n${err}`.split("\n").filter((l) => /error:|\*\* (ARCHIVE|EXPORT) FAILED|Error Domain/.test(l));
  return lines.slice(0, 6).join("\n") || err.trim().split("\n").slice(-4).join("\n");
}

export async function publishSafari(options: SafariPublishOptions): Promise<SafariPublishResult> {
  const run = options.run ?? defaultRun;
  const platform = options.platform ?? "macos";
  const upload = !options.noUpload;
  const key = { ...appStoreKeyFromEnv(), ...options.key };

  if ((options.platformName ?? process.platform) !== "darwin" && !options.dryRun) {
    return {
      ok: false,
      stage: "needs-macos",
      message:
        "Publishing a Safari extension needs macOS with Xcode: the app is archived and signed with `xcodebuild`, which exists nowhere else. On Windows or Linux, run this command in CI on a macOS runner (for example GitHub Actions `runs-on: macos-latest`).",
    };
  }

  const missing: string[] = [];
  if (!options.developmentTeam) missing.push("developmentTeam (--team, or safari.developmentTeam in the config)");
  const version = appVersionFrom(options.version);
  if (!version) missing.push(`a version Apple accepts (the manifest version "${options.version}" must start with numbers, such as 1.2.3)`);
  if (upload) {
    if (!key.keyId) missing.push("APPSTORE_API_KEY_ID");
    if (!key.issuerId) missing.push("APPSTORE_API_ISSUER_ID");
    if (!key.keyPath) missing.push("APPSTORE_API_KEY_PATH");
    else if (!existsSync(key.keyPath) && !options.dryRun) missing.push(`the key file ${key.keyPath} (APPSTORE_API_KEY_PATH)`);
  }
  if (missing.length > 0) {
    return { ok: false, stage: "missing-input", missing, message: `Cannot publish to App Store Connect, missing: ${missing.join("; ")}.` };
  }

  const project = await findXcodeproj(options.projectLocation);
  if (!project) {
    return {
      ok: false,
      stage: "no-project",
      message: `No .xcodeproj under ${options.projectLocation}. Run \`extkit safari\` first (or pass --project-location).`,
    };
  }
  const name = basename(project).replace(/\.xcodeproj$/, "");
  const buildNumber = options.buildNumber ?? timestampBuildNumber();
  const archivePath = join(options.projectLocation, "archive", `${name}.xcarchive`);
  const exportPath = join(options.projectLocation, "archive", "export");
  const plistPath = join(options.projectLocation, "archive", "ExportOptions.plist");
  const auth = key.keyId && key.issuerId && key.keyPath
    ? ["-allowProvisioningUpdates", "-authenticationKeyPath", key.keyPath, "-authenticationKeyID", key.keyId, "-authenticationKeyIssuerID", key.issuerId]
    : ["-allowProvisioningUpdates"];

  const archive = [
    "xcodebuild", "archive",
    "-project", project,
    "-scheme", `${name} (${platform === "ios" ? "iOS" : "macOS"})`,
    "-configuration", "Release",
    "-archivePath", archivePath,
    ...(platform === "ios" ? ["-destination", "generic/platform=iOS"] : ["-destination", "generic/platform=macOS"]),
    `DEVELOPMENT_TEAM=${options.developmentTeam}`,
    `MARKETING_VERSION=${version}`,
    `CURRENT_PROJECT_VERSION=${buildNumber}`,
    ...auth,
  ];
  const exportCmd = ["xcodebuild", "-exportArchive", "-archivePath", archivePath, "-exportPath", exportPath, "-exportOptionsPlist", plistPath, ...auth];
  const commands = [archive, exportCmd];

  if (options.dryRun) {
    return {
      ok: true,
      stage: "validated",
      commands,
      buildNumber,
      archivePath,
      message: `Dry run: ${name} ${version} (${buildNumber}) would be archived and ${upload ? "uploaded to App Store Connect" : `exported to ${exportPath}`}.`,
    };
  }

  await mkdir(join(options.projectLocation, "archive"), { recursive: true });
  await Bun.write(plistPath, exportOptionsPlist(options.developmentTeam, upload));

  const a = await run(archive);
  if (a.code !== 0) {
    return { ok: false, stage: "archive-error", commands, message: `xcodebuild archive failed (exit ${a.code}).\n${xcodeErrors(a.stdout, a.stderr)}` };
  }
  const e = await run(exportCmd);
  if (e.code !== 0) {
    return { ok: false, stage: "export-error", archivePath, commands, message: `xcodebuild -exportArchive failed (exit ${e.code}).\n${xcodeErrors(e.stdout, e.stderr)}` };
  }
  return upload
    ? {
        ok: true,
        stage: "uploaded",
        archivePath,
        buildNumber,
        commands,
        message: `Uploaded ${name} ${version} (build ${buildNumber}) to App Store Connect. It appears there after processing (a few minutes). Add it to the version, fill in the listing, and submit it for App Review.`,
      }
    : {
        ok: true,
        stage: "exported",
        archivePath,
        exportPath,
        buildNumber,
        commands,
        message: `Exported ${name} ${version} (build ${buildNumber}) to ${exportPath}. Not uploaded.`,
      };
}
