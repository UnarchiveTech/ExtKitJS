import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

export interface SafariConvertOptions {
  outDir: string;
  appName: string;
  bundleIdentifier?: string | undefined;
  projectLocation?: string;
  developmentTeam?: string | undefined;
  appIcon?: string | undefined;
  macOsOnly?: boolean | undefined;
  forceRegenerate?: boolean | undefined;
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
  bundleIdentifier?: string | undefined;
  developmentTeam?: string | undefined;
  commandArgs?: string[];
  requiresMacOS: boolean;
  message: string;
}

/**
 * Where the generated Xcode project goes. The converter writes into the current directory unless told otherwise,
 * which would drop an app project next to `package.json`, so the default is the git-ignored `.extkit/safari`.
 * A relative `location` is resolved from the project root.
 */
export function resolveSafariProjectLocation(rootDir: string, location?: string): string {
  if (!location) return join(rootDir, ".extkit", "safari");
  return isAbsolute(location) ? location : resolve(rootDir, location);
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

  const proc = Bun.spawn(["xcrun", ...args], { stdout: "pipe", stderr: "pipe", env: process.env });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const err = await new Response(proc.stderr).text();
    const message = err.trim() ? err : await explainSilentFailure(exitCode, options);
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
      message,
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

/** Exit code of a process that aborted (SIGABRT, 128 + 6). */
const ABORTED = 134;

/**
 * `safari-web-extension-converter` prints nothing when it fails to overwrite a project that is already there: it aborts
 * (exit 134) with an empty stderr. Say that, and the fix, instead of only the exit code.
 */
async function explainSilentFailure(exitCode: number, options: SafariConvertOptions): Promise<string> {
  if (exitCode === ABORTED && options.projectLocation && !options.forceRegenerate) {
    const existing = await firstMatch(options.projectLocation, ".xcodeproj");
    if (existing) {
      return `The Xcode project already exists (${existing}). The converter stops without a message instead of replacing it. Run again with --force to regenerate it.`;
    }
  }
  return `xcrun exited with code ${exitCode}`;
}

export interface SafariRunOptions {
  /** Where the converter wrote the Xcode project (`<projectLocation>/<App>/<App>.xcodeproj`). */
  projectLocation: string;
  /** Sign with this team instead of ad hoc. Ad-hoc builds need Safari's "Allow Unsigned Extensions". */
  developmentTeam?: string | undefined;
}

export interface SafariRunResult {
  ok: boolean;
  stage: "no-project" | "build-error" | "no-app" | "open-error" | "opened";
  appPath?: string;
  /** What is left for the user to do in Safari (it cannot be scripted). */
  nextSteps: string[];
  message: string;
}

const SAFARI_MANUAL_STEPS = [
  "Safari > Settings > Advanced: tick \"Show features for web developers\".",
  "Develop > Allow Unsigned Extensions (Safari resets this each time it quits).",
  "Safari > Settings > Extensions: tick the extension and allow website access.",
];

async function firstMatch(dir: string, suffix: string, depth = 1): Promise<string | undefined> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) if (e.name.endsWith(suffix)) return join(dir, e.name);
  if (depth > 0) {
    for (const e of entries) {
      if (e.isDirectory()) {
        const hit = await firstMatch(join(dir, e.name), suffix, depth - 1);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

/**
 * Builds the macOS app of a converted Safari project with `xcodebuild` (ad-hoc signed unless a team is given) and opens
 * it, which registers the extension with Safari. Enabling the extension in Safari stays manual.
 */
export async function runSafariApp(options: SafariRunOptions): Promise<SafariRunResult> {
  const nextSteps = SAFARI_MANUAL_STEPS;
  const project = await firstMatch(options.projectLocation, ".xcodeproj");
  if (!project) {
    return {
      ok: false,
      stage: "no-project",
      nextSteps: [],
      message: `No .xcodeproj found under ${options.projectLocation}. Run \`extkit safari\` first.`,
    };
  }
  const name = project.slice(project.lastIndexOf("/") + 1).replace(/\.xcodeproj$/, "");
  const derived = join(options.projectLocation, "build");
  const args = [
    "-project",
    project,
    "-scheme",
    `${name} (macOS)`,
    "-configuration",
    "Debug",
    "-derivedDataPath",
    derived,
    ...(options.developmentTeam
      ? [`DEVELOPMENT_TEAM=${options.developmentTeam}`]
      : ["CODE_SIGN_IDENTITY=-", "CODE_SIGNING_REQUIRED=YES", "CODE_SIGNING_ALLOWED=YES", "DEVELOPMENT_TEAM="]),
    "build",
  ];
  const build = Bun.spawn(["xcodebuild", ...args], { stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err, code] = await Promise.all([
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
    build.exited,
  ]);
  if (code !== 0) {
    const errors = `${out}\n${err}`
      .split("\n")
      .filter((l) => /error:/.test(l))
      .slice(0, 5)
      .join("\n");
    return {
      ok: false,
      stage: "build-error",
      nextSteps: [],
      message: `xcodebuild failed (exit ${code}).${errors ? `\n${errors}` : err ? `\n${err.trim()}` : ""}`,
    };
  }
  const appPath = await firstMatch(join(derived, "Build", "Products", "Debug"), ".app", 0);
  if (!appPath) {
    return { ok: false, stage: "no-app", nextSteps: [], message: `The build succeeded but no .app was found in ${derived}.` };
  }
  const open = Bun.spawn(["open", appPath], { stdout: "pipe", stderr: "pipe", env: process.env });
  if ((await open.exited) !== 0) {
    return { ok: false, stage: "open-error", appPath, nextSteps: [], message: `Could not open ${appPath}.` };
  }
  return {
    ok: true,
    stage: "opened",
    appPath,
    nextSteps: options.developmentTeam ? nextSteps.slice(2) : nextSteps,
    message: `Opened ${appPath}. Enable the extension in Safari:\n${(options.developmentTeam ? nextSteps.slice(2) : nextSteps).map((s, i) => `  ${i + 1}. ${s}`).join("\n")}`,
  };
}
