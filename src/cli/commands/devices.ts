// `extkit compat|compatibility|devices|install`: split out of cli.ts.
import { buildExtension } from "../../build";
import { checkAdapterCompatibility, formatCompatCheckReport, formatCompatMatrix, getCompatibilityMatrix } from "../../browsers/adapters";
import { discoverDevices, formatDeviceInstallResult, formatDevicesReport, installOnDevice, scaffoldDiagnosticProbeExtension } from "../../browsers/devices";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { BrowserInstallError, installBrowser, type ManagedBrowser } from "../../browsers/install";
import { loadConfig } from "../../config";
import { DEFAULT_OUT_ROOT } from "../../build/out-dir";
import { printReport } from "../ui";
import { canAnimate, createProgressBar } from "../progress";
import type { CliContext } from "./context";

export async function runCompat(ctx: CliContext): Promise<void> {
  const { targetDir, positionals, browser, manifestVersion, json, tier, checkCompat, probe, rawTarget } = ctx;
  if (probe) {
    const outDir = positionals[0] ? resolve(positionals[0]) : resolve(process.cwd(), DEFAULT_OUT_ROOT, "extkit-probe");
    const probeRes = await scaffoldDiagnosticProbeExtension(outDir, { browser });
    printReport(probeRes, json, (d) => `Scaffolded diagnostic probe extension -> ${d.outDir}`);
    return;
  }
  if (checkCompat) {
    const checkRes = await checkAdapterCompatibility(targetDir, {
      target: rawTarget ?? positionals[0],
      browser,
      manifestVersion,
    });
    printReport(checkRes, json, (data, ansi) => formatCompatCheckReport(data, ansi));
    if (!checkRes.compatible) process.exit(1);
    return;
  }
  const report = getCompatibilityMatrix({ target: rawTarget ?? positionals[0], tier });
  printReport(report, json, (data, ansi) => formatCompatMatrix(data, ansi));
  return;
}

export async function runDevices(ctx: CliContext): Promise<void> {
  const { json, devicePlatform } = ctx;
  const report = await discoverDevices({ platform: devicePlatform });
  printReport(report, json, (data, ansi) => formatDevicesReport(data, ansi));
  return;
}

/** `extkit install-browser chrome|firefox[@version]`: download a browser into extkit's cache. */
export async function runInstallBrowser(ctx: CliContext): Promise<void> {
  const browserSpec = /^(chrome|firefox)(?:@(.+))?$/i.exec(ctx.positionals[0] ?? "");
  if (!browserSpec) {
    console.error("Usage: extkit install-browser chrome|firefox[@version]   (to put a build on a phone or tablet, use extkit install-device)");
    process.exit(2);
  }
  await runBrowserInstall(ctx, browserSpec[1]!.toLowerCase() as ManagedBrowser, browserSpec[2]);
}

/** `extkit install-device`: put a build on a connected device. */
export async function runInstallDevice(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json, device, fromBuildDir, dryRun } = ctx;
  const cfg = await loadConfig(targetDir, { browser, manifestVersion });
  const installOutDir =
    fromBuildDir ??
    (existsSync(join(cfg.outDir, "manifest.json"))
      ? cfg.outDir
      : (await buildExtension(targetDir, { browser, manifestVersion })).outDir);
  const installRes = await installOnDevice({
    target: browser ?? cfg.browser,
    outDir: installOutDir,
    deviceId: typeof device === "string" ? device : undefined,
    dryRun,
  });
  printReport(installRes, json, (data, ansi) => formatDeviceInstallResult(data, ansi));
  if (!installRes.ok) process.exit(1);
  return;
}

async function runBrowserInstall(ctx: CliContext, browser: ManagedBrowser, version: string | undefined): Promise<void> {
  const { json, force } = ctx;
  // A progress bar under the "Downloading" line, on a terminal only. Pipes, CI and --json get the plain lines as before.
  const bar = createProgressBar({ animate: !json && canAnimate() });
  try {
    const res = await installBrowser(browser, {
      version,
      force,
      // Progress goes to stderr so `--json` output stays clean.
      onProgress: (message) => {
        bar.done();
        // process.stderr.write, not console.error: on a terminal Bun colors console.error red, which made progress look like an error.
        process.stderr.write(`[extkit install-browser] ${message}\n`);
      },
      onBytes: (written, total) => bar.update(written, total),
    });
    bar.done();
    if (json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(
      `${res.installed ? "Installed" : "Already installed:"} ${browser === "chrome" ? "Chrome for Testing" : "Firefox"} ${res.version}\n  ${res.executable}\n` +
        `extkit dev --open, extkit start and extkit test use it automatically unless a flag, config or environment variable names another browser.`,
    );
  } catch (err) {
    bar.done();
    if (err instanceof BrowserInstallError) {
      console.error(`extkit install-browser: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
