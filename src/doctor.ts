import { existsSync } from "node:fs";
import { join } from "node:path";
import { findBrowserExecutable } from "./browser";
import { loadConfig, type LoadConfigOverrides } from "./config";

export interface DoctorCheck {
  name: string;
  status: "pass" | "warn" | "fail";
  message: string;
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  bunVersion: string;
  platform: string;
  checks: DoctorCheck[];
}

/**
 * Verifies the local Bun runtime, native dependencies (`oxc-parser`, `Bun.Image`),
 * browser executables, and project configuration.
 */
export async function runDoctor(
  rootDir = process.cwd(),
  options: LoadConfigOverrides = {},
): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  const [major, minor] = Bun.version.split(".").map((n) => Number(n.replace(/\D.*$/, "")));
  const bunOk = (major ?? 0) > 1 || ((major ?? 0) === 1 && (minor ?? 0) >= 4);
  checks.push({
    name: "bun-version",
    status: bunOk ? "pass" : "fail",
    message: `Bun ${Bun.version} (${process.platform}/${process.arch})`,
    ...(!bunOk ? { fix: "Upgrade to Bun >= 1.4.0 (`bun upgrade`)." } : {}),
  });

  try {
    await import("oxc-parser");
    checks.push({
      name: "oxc-parser",
      status: "pass",
      message: "oxc-parser AST engine loaded",
    });
  } catch {
    checks.push({
      name: "oxc-parser",
      status: "warn",
      message: "oxc-parser unavailable; using regex metadata fallback",
      fix: "Run `bun install` to install oxc-parser.",
    });
  }

  const hasBunImage = Boolean((Bun as unknown as { Image?: unknown }).Image);
  checks.push({
    name: "bun-image",
    status: hasBunImage ? "pass" : "warn",
    message: hasBunImage ? "Bun.Image icon resizer available" : "Bun.Image unavailable",
    ...(!hasBunImage ? { fix: "Upgrade Bun or pre-generate public/icons/*.png." } : {}),
  });

  const chromeExe = findBrowserExecutable("chrome");
  checks.push({
    name: "browser-chrome",
    status: chromeExe ? "pass" : "warn",
    message: chromeExe ? `Chromium/Chrome found at ${chromeExe}` : "No Chrome/Edge/Brave executable found",
    ...(!chromeExe ? { fix: "Install Chrome/Chromium for `bunext dev --open` and `bunext test --browser chrome`." } : {}),
  });

  const firefoxExe = findBrowserExecutable("firefox");
  checks.push({
    name: "browser-firefox",
    status: firefoxExe ? "pass" : "warn",
    message: firefoxExe ? `Firefox found at ${firefoxExe}` : "No Firefox executable found",
    ...(!firefoxExe ? { fix: "Install Firefox for `bunext test --browser firefox`." } : {}),
  });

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
      ...(!existsSync(cfg.entrypointsDir) ? { fix: "Run `bunext init` or check `srcDir`." } : {}),
    });

    const hasPreparedTypes = existsSync(join(cfg.rootDir, ".bunext", "types", "imports.d.ts"));
    checks.push({
      name: "prepared-types",
      status: hasPreparedTypes ? "pass" : "warn",
      message: hasPreparedTypes
        ? ".bunext/types/imports.d.ts present"
        : ".bunext/types/imports.d.ts not generated yet",
      ...(!hasPreparedTypes ? { fix: "Run `bunext prepare`." } : {}),
    });
  } catch (err) {
    checks.push({
      name: "project-config",
      status: "fail",
      message: `Failed to load project config: ${err instanceof Error ? err.message : String(err)}`,
      fix: "Check bunext.config.ts / wxt.config.ts syntax or missing dependencies.",
    });
  }

  return {
    ok: !checks.some((c) => c.status === "fail"),
    bunVersion: Bun.version,
    platform: `${process.platform}/${process.arch}`,
    checks,
  };
}
