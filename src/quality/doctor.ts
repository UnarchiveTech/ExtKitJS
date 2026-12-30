import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { auditExtension } from "./index";
import { isBrandedChromePath, resolveBrowserBinary } from "../browsers/browser";
import { loadConfig, type LoadConfigOverrides } from "../config";
import { DEFAULT_OUT_ROOT, outDirRoot } from "../build/out-dir";
import { prepareProject, tsconfigMissesChromeTypes } from "../project/prepare";

export interface DoctorCheck {
  name: string;
  status: "pass" | "warn" | "fail";
  message: string;
  fix?: string;
  /** `doctor --fix` repaired this check; `message` says what changed. */
  fixed?: boolean;
}

/** The first browser-automation library the project lists in package.json, if any. */
function browserTestLibrary(rootDir: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    return ["@playwright/test", "playwright", "playwright-core", "puppeteer", "puppeteer-core"].find((name) => name in deps);
  } catch {
    return undefined;
  }
}

export interface DoctorOptions extends LoadConfigOverrides {
  /** Apply the safe fixes: generate types, patch `.gitignore`, add missing permissions, install dependencies. */
  fix?: boolean;
  /** Runs a command; replaced in tests. */
  run?: (cmd: string[], cwd: string) => ToolRunResult;
}

export interface DoctorReport {
  ok: boolean;
  /** Names of the checks `--fix` repaired. */
  fixed?: string[];
  bunVersion: string;
  platform: string;
  checks: DoctorCheck[];
}

export interface ToolRunResult {
  ok: boolean;
  stdout: string;
}

function runTool(cmd: string[]): ToolRunResult {
  try {
    const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
    return { ok: p.exitCode === 0, stdout: p.stdout.toString().trim() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

const SELECT_XCODE = "Run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.";

/**
 * Checks the macOS toolchain `extkit safari` needs: a selected Xcode (not just the command line tools) and Apple's
 * `safari-web-extension-converter`. The command line tools alone leave `xcodebuild` and the converter missing.
 */
export function checkSafariToolchain(run: (cmd: string[]) => ToolRunResult = runTool): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const selected = run(["xcode-select", "-p"]);
  if (!selected.ok || !selected.stdout) {
    checks.push({
      name: "safari-xcode",
      status: "warn",
      message: "No developer directory is selected (Xcode is not installed or not selected)",
      fix: `Install Xcode from the App Store, then run \`sudo xcode-select -s /Applications/Xcode.app/Contents/Developer\`.`,
    });
  } else if (selected.stdout.includes("CommandLineTools")) {
    checks.push({
      name: "safari-xcode",
      status: "warn",
      message: `Only the command line tools are selected (${selected.stdout}); \`xcodebuild\` and the Safari converter need full Xcode`,
      fix: SELECT_XCODE,
    });
  } else {
    checks.push({ name: "safari-xcode", status: "pass", message: `Xcode selected at ${selected.stdout}` });
  }
  const converter = run(["xcrun", "--find", "safari-web-extension-converter"]);
  checks.push({
    name: "safari-converter",
    status: converter.ok && converter.stdout ? "pass" : "warn",
    message:
      converter.ok && converter.stdout
        ? `safari-web-extension-converter found at ${converter.stdout}`
        : "safari-web-extension-converter not found",
    ...(converter.ok && converter.stdout ? {} : { fix: `Install Xcode and select it. ${SELECT_XCODE}` }),
  });
  return checks;
}

/**
 * The folder to ignore for a build output: its top folder ("dist" for "dist/chrome-mv3"), null when it lies outside the
 * project. When that top folder holds the project's own source (`outDir: "src/out"`), ignoring it would hide the source,
 * so the output's own folder is ignored instead.
 */
export function outFolderToIgnore(cfg: { rootDir: string; outDir: string; srcDir: string; entrypointsDir: string; publicDir?: string | undefined }): string | null {
  const top = outDirRoot(cfg.rootDir, cfg.outDir);
  if (top === undefined) return null;
  const rel = (p: string | undefined) => (p ? relative(resolve(cfg.rootDir), resolve(p)).replaceAll("\\", "/").split("/")[0] : undefined);
  const sourceTops = new Set([rel(cfg.srcDir), rel(cfg.entrypointsDir), rel(cfg.publicDir), "src", "public", "entrypoints"]);
  if (!sourceTops.has(top)) return top;
  const outRel = relative(resolve(cfg.rootDir), resolve(cfg.outDir)).replaceAll("\\", "/");
  // "src/out/chrome-mv3" -> "src/out"; "src/out" stays.
  return /-mv[23]$/.test(outRel) && outRel.includes("/") ? outRel.slice(0, outRel.lastIndexOf("/")) : outRel;
}

/** What must stay out of git: dependencies, the build output folder (".extension" unless `outDir` says otherwise) and generated files. */
function ignoreEntries(outRoot: string | null | undefined): string[] {
  // null: the output folder is outside the project, so there is nothing of it to ignore.
  return ["node_modules/", ...(outRoot === null ? [] : [`${outRoot ?? DEFAULT_OUT_ROOT}/`]), ".extkit/"];
}

const hasIgnore = (lines: string[], entry: string): boolean => {
  const bare = entry.replace(/\/$/, "");
  return lines.some((l) => {
    // `**/.extkit`, `/.extkit` and `.extkit/**` all ignore the folder too.
    const t = l.trim().replace(/^\*\*\//, "").replace(/^\//, "");
    return t === entry || t === bare || t === `${bare}/*` || t === `${bare}/**`;
  });
};

/** Build output and generated files belong out of git. Only an existing `.gitignore` (or a git repository) is touched. */
async function checkGitignore(rootDir: string, applyFixes: boolean, fixed: string[], outRoot?: string | null): Promise<DoctorCheck> {
  const IGNORE_ENTRIES = ignoreEntries(outRoot);
  const path = join(rootDir, ".gitignore");
  const exists = existsSync(path);
  if (!exists && !existsSync(join(rootDir, ".git"))) {
    return { name: "gitignore", status: "pass", message: "Not a git repository; no .gitignore needed" };
  }
  let text = "";
  if (exists) {
    try {
      text = await Bun.file(path).text();
    } catch (err) {
      return { name: "gitignore", status: "warn", message: `.gitignore cannot be read: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const missing = IGNORE_ENTRIES.filter((e) => !hasIgnore(lines, e));
  if (missing.length === 0) return { name: "gitignore", status: "pass", message: `.gitignore covers ${IGNORE_ENTRIES.map((e) => e.replace(/\/$/, "")).join(", ")}` };
  if (applyFixes) {
    await Bun.write(path, `${text}${text === "" || text.endsWith("\n") ? "" : eol}${missing.join(eol)}${eol}`);
    fixed.push("gitignore");
    return { name: "gitignore", status: "pass", message: `.gitignore was missing ${missing.join(", ")}; added`, fixed: true };
  }
  return {
    name: "gitignore",
    status: "warn",
    message: `.gitignore does not list ${missing.join(", ")}`,
    fix: "Run `extkit doctor --fix`, or add them to .gitignore.",
  };
}

/**
 * Verifies the local Bun runtime, native dependencies (`oxc-parser`, `Bun.Image`),
 * browser executables, and project configuration.
 */
export async function runDoctor(rootDir = process.cwd(), doctorOptions: DoctorOptions = {}): Promise<DoctorReport> {
  const { fix: applyFixes = false, run: runCmd, ...options } = doctorOptions;
  const run = runCmd ?? ((cmd: string[], cwd: string) => {
    try {
      const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
      return { ok: p.exitCode === 0, stdout: p.stdout.toString().trim() };
    } catch {
      return { ok: false, stdout: "" };
    }
  });
  const checks: DoctorCheck[] = [];
  const fixed: string[] = [];

  const [major, minor] = Bun.version.split(".").map((n) => Number(n.replace(/\D.*$/, "")));
  const bunOk = (major ?? 0) > 1 || ((major ?? 0) === 1 && (minor ?? 0) >= 5);
  checks.push({
    name: "bun-version",
    status: bunOk ? "pass" : "fail",
    message: `Bun ${Bun.version} (${process.platform}/${process.arch})`,
    ...(!bunOk ? { fix: "Upgrade to Bun >= 1.5.0 (`bun upgrade`)." } : {}),
  });

  try {
    await import("oxc-parser");
    checks.push({
      name: "oxc-parser",
      status: "pass",
      message: "oxc-parser AST engine loaded",
    });
  } catch {
    // `bun install` only reads package.json and the lockfile, so it is safe to run for the user.
    const installed = applyFixes && existsSync(join(rootDir, "package.json")) && run(["bun", "install"], rootDir).ok;
    if (installed) fixed.push("oxc-parser");
    checks.push({
      name: "oxc-parser",
      status: installed ? "pass" : "warn",
      message: installed ? "oxc-parser was missing; ran `bun install`" : "oxc-parser unavailable; using regex metadata fallback",
      ...(installed ? { fixed: true } : { fix: "Run `bun install` to install oxc-parser." }),
    });
  }

  const hasBunImage = Boolean((Bun as unknown as { Image?: unknown }).Image);
  checks.push({
    name: "bun-image",
    status: hasBunImage ? "pass" : "warn",
    message: hasBunImage ? "Bun.Image icon resizer available" : "Bun.Image unavailable",
    ...(!hasBunImage ? { fix: "Upgrade Bun or pre-generate public/icons/*.png." } : {}),
  });

  const browserCheck = (
    name: string,
    browser: "chrome" | "firefox",
    label: string,
    flag: string,
    fix: string,
  ) => {
    try {
      const found = resolveBrowserBinary(browser);
      const via = found && found.source !== "system" ? ` (from ${found.origin})` : "";
      checks.push({
        name,
        status: found ? "pass" : "warn",
        message: found ? `${label} found at ${found.path}${via}` : `No ${label} executable found`,
        ...(!found ? { fix } : {}),
      });
    } catch (err) {
      checks.push({
        name,
        status: "fail",
        message: err instanceof Error ? err.message : String(err),
        fix: `Correct the path, or unset it. You can also pass ${flag} <path> to dev, start and test.`,
      });
    }
  };
  browserCheck(
    "browser-chrome",
    "chrome",
    "Chromium/Chrome",
    "--chromium-binary",
    "Run `extkit install-browser chrome` to download Chrome for Testing, or point at a browser with --chromium-binary, webExt.binaries.chrome or CHROME_FOR_TESTING_PATH.",
  );
  browserCheck(
    "browser-firefox",
    "firefox",
    "Firefox",
    "--gecko-binary",
    "Run `extkit install-browser firefox` to download Firefox, or point at a browser with --gecko-binary, webExt.binaries.firefox or FIREFOX_BINARY.",
  );

  const adb = Bun.which("adb");
  checks.push({
    name: "android-adb",
    status: adb ? "pass" : "warn",
    message: adb ? `adb found at ${adb}` : "adb not in PATH (optional, only needed for firefox-android)",
  });

  try {
    const cfg = await loadConfig(rootDir, options);
    checks.push({
      name: "project-config",
      status: existsSync(cfg.entrypointsDir) ? "pass" : "warn",
      message: existsSync(cfg.entrypointsDir)
        ? `Config loaded (${cfg.browser} MV${cfg.manifestVersion}, entrypoints=${cfg.entrypointsDir})`
        : `Config loaded, but entrypoints directory not found at ${cfg.entrypointsDir}`,
      ...(!existsSync(cfg.entrypointsDir) ? { fix: "Run `extkit init` or check `srcDir`." } : {}),
    });

    if (process.platform === "darwin" && (cfg.browser === "safari" || cfg.safari || options.browser === "safari")) {
      checks.push(...checkSafariToolchain());
    }

    let hasPreparedTypes = existsSync(join(cfg.rootDir, ".extkit", "types", "imports.d.ts"));
    let preparedNow = false;
    // A folder that is not an extension project gets no generated files.
    const isProject = existsSync(cfg.entrypointsDir);
    if (!hasPreparedTypes && applyFixes && isProject) {
      try {
        await prepareProject(rootDir, options);
        hasPreparedTypes = existsSync(join(cfg.rootDir, ".extkit", "types", "imports.d.ts"));
        preparedNow = hasPreparedTypes;
      } catch { /* reported below as still missing */ }
    }
    if (preparedNow) fixed.push("prepared-types");
    checks.push({
      name: "prepared-types",
      status: hasPreparedTypes ? "pass" : "warn",
      message: preparedNow
        ? ".extkit/types/imports.d.ts was missing; ran `extkit prepare`"
        : hasPreparedTypes
          ? ".extkit/types/imports.d.ts present"
          : ".extkit/types/imports.d.ts not generated yet",
      ...(preparedNow ? { fixed: true } : {}),
      ...(!hasPreparedTypes ? { fix: "Run `extkit prepare`." } : {}),
    });

    const tsconfigProblem = tsconfigMissesChromeTypes(cfg.rootDir);
    if (tsconfigProblem) {
      checks.push({
        name: "tsconfig-types",
        status: "warn",
        message: tsconfigProblem.split(". Use ")[0]!,
        fix: `Use "include": ["./**/*", "./.extkit/types/**/*.d.ts"] in tsconfig.json and remove "files".`,
      });
    }

    const testLibrary = browserTestLibrary(cfg.rootDir);
    if (testLibrary) {
      let chrome: ReturnType<typeof resolveBrowserBinary>;
      try {
        chrome = resolveBrowserBinary("chrome", { rootDir: cfg.rootDir });
      } catch {
        chrome = undefined; // a bad path is reported where the browser is started
      }
      if (chrome && isBrandedChromePath(chrome.path)) {
        checks.push({
          name: "test-browser",
          status: "warn",
          message: `${testLibrary} is installed, but the Chrome extkit would give it is Google Chrome (${chrome.path}), which ignores --load-extension since version 137`,
          fix: 'Run "extkit install-browser chrome". Playwright and Puppeteer can then use Chrome for Testing (see launchPlaywrightExtension in extkitjs/playwright and launchPuppeteerExtension in extkitjs/puppeteer).',
        });
      }
    }

    checks.push(await checkGitignore(cfg.rootDir, applyFixes && isProject, fixed, outFolderToIgnore(cfg)));

    try {
      const audit = await auditExtension(rootDir, { ...options, fix: applyFixes });
      const applied = audit.appliedFixes ?? [];
      const missing = audit.suggestedPermissions.filter((p) => !applied.includes(p));
      if (applied.length > 0) fixed.push("permissions");
      checks.push({
        name: "permissions",
        status: missing.length > 0 ? "warn" : "pass",
        message:
          applied.length > 0
            ? `Added ${applied.map((p) => `"${p}"`).join(", ")} to manifest.permissions${missing.length > 0 ? `; still missing: ${missing.join(", ")}` : ""}`
            : missing.length > 0
              ? `Code calls APIs that need: ${missing.join(", ")}`
              : "Every API the code calls has its permission",
        ...(applied.length > 0 && missing.length === 0 ? { fixed: true } : {}),
        ...(missing.length > 0 ? { fix: "Run `extkit doctor --fix`, or add them to manifest.permissions." } : {}),
      });
    } catch {
      // The project-config check above already reports a config that does not load.
    }
  } catch (err) {
    checks.push({
      name: "project-config",
      status: "fail",
      message: `Failed to load project config: ${err instanceof Error ? err.message : String(err)}`,
      fix: "Check extkit.config.ts / wxt.config.ts syntax or missing dependencies.",
    });
  }

  return {
    ok: !checks.some((c) => c.status === "fail"),
    ...(fixed.length > 0 ? { fixed } : {}),
    bunVersion: Bun.version,
    platform: `${process.platform}/${process.arch}`,
    checks,
  };
}
