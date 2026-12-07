import { existsSync } from "node:fs";
import { join } from "node:path";

export interface SafariConvertOptions {
  outDir: string;
  appName: string;
  bundleIdentifier?: string;
  projectLocation?: string;
  developmentTeam?: string;
  appIcon?: string;
  macOsOnly?: boolean;
  forceRegenerate?: boolean;
  dryRun?: boolean;
}

export type SafariConvertStage =
  | "assets-missing"
  | "assets-ready-macos-required"
  | "xcode-error"
  | "xcode-ready";

export interface SafariConvertResult {
  ok: boolean;
  stage: SafariConvertStage;
  outDir: string;
  manifestPath: string;
  projectLocation?: string;
  bundleIdentifier?: string;
  developmentTeam?: string;
  commandArgs?: string[];
  requiresMacOS: boolean;
  message: string;
}

/**
 * Verifies built Safari WebExtension assets (`manifest.json` in `outDir`) and wraps them
 * into an Xcode project on macOS via `xcrun safari-web-extension-converter`.
 */
export async function convertSafariExtension(
  options: SafariConvertOptions,
): Promise<SafariConvertResult> {
  const manifestPath = join(options.outDir, "manifest.json");
  const requiresMacOS = process.platform !== "darwin";

  if (!existsSync(options.outDir) || !existsSync(manifestPath)) {
    return {
      ok: false,
      stage: "assets-missing",
      outDir: options.outDir,
      manifestPath,
      ...(options.projectLocation ? { projectLocation: options.projectLocation } : {}),
      requiresMacOS,
      message: `Safari WebExtension assets missing: expected ${manifestPath}. Run \`extkit build --browser safari\` first.`,
    };
  }

  const args = [
    "safari-web-extension-converter",
    options.outDir,
    "--app-name",
    options.appName,
    "--no-open",
    "--no-prompt",
    ...(options.bundleIdentifier ? ["--bundle-identifier", options.bundleIdentifier] : []),
    ...(options.projectLocation ? ["--project-location", options.projectLocation] : []),
    ...(options.macOsOnly ? ["--macos-only"] : []),
    ...(options.forceRegenerate ? ["--force"] : []),
  ];

  if (options.dryRun) {
    return {
      ok: true,
      stage: "xcode-ready",
      outDir: options.outDir,
      manifestPath,
      ...(options.projectLocation ? { projectLocation: options.projectLocation } : {}),
      ...(options.bundleIdentifier ? { bundleIdentifier: options.bundleIdentifier } : {}),
      ...(options.developmentTeam ? { developmentTeam: options.developmentTeam } : {}),
      commandArgs: args,
      requiresMacOS,
      message: `Dry-run: xcrun ${args.join(" ")}`,
    };
  }

  if (requiresMacOS) {
    return {
      ok: false,
      stage: "assets-ready-macos-required",
      outDir: options.outDir,
      manifestPath,
      ...(options.projectLocation ? { projectLocation: options.projectLocation } : {}),
      requiresMacOS: true,
      message: `Safari WebExtension assets verified at ${options.outDir} (manifest.json present). Xcode wrapping requires macOS with Xcode (\`xcrun safari-web-extension-converter\`).`,
    };
  }

  const proc = Bun.spawn(["xcrun", ...args], { stdout: "pipe", stderr: "pipe" });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const err = await new Response(proc.stderr).text();
    return {
      ok: false,
      stage: "xcode-error",
      outDir: options.outDir,
      manifestPath,
      ...(options.projectLocation ? { projectLocation: options.projectLocation } : {}),
      ...(options.bundleIdentifier ? { bundleIdentifier: options.bundleIdentifier } : {}),
      ...(options.developmentTeam ? { developmentTeam: options.developmentTeam } : {}),
      commandArgs: args,
      requiresMacOS: false,
      message: err || `xcrun exited with code ${exitCode}`,
    };
  }

  return {
    ok: true,
    stage: "xcode-ready",
    outDir: options.outDir,
    manifestPath,
    ...(options.projectLocation ? { projectLocation: options.projectLocation } : {}),
    ...(options.bundleIdentifier ? { bundleIdentifier: options.bundleIdentifier } : {}),
    ...(options.developmentTeam ? { developmentTeam: options.developmentTeam } : {}),
    commandArgs: args,
    requiresMacOS: false,
    message: `Safari Xcode project generated from ${options.outDir}${options.projectLocation ? ` at ${options.projectLocation}` : ""}.`,
  };
}
