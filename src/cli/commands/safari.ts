// `extkit safari`: split out of cli.ts.
import { buildExtension } from "../../build";
import { convertSafariExtension, resolveSafariProjectLocation, runSafariApp } from "../../publish/safari";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../config";
import { canAnimate, createSpinner } from "../progress";
import type { CliContext } from "./context";

export async function runSafari(ctx: CliContext): Promise<void> {
  const { targetDir, manifestVersion, json, bundleId, developmentTeam, appName, macOsOnly, projectLocation, run: runSafari, dryRun, force } = ctx;
  const cfg = await loadConfig(targetDir, { browser: "safari", manifestVersion });
  const built = existsSync(join(cfg.outDir, "manifest.json"))
    ? { outDir: cfg.outDir }
    : await buildExtension(targetDir, { browser: "safari", manifestVersion });
  const safariProject = resolveSafariProjectLocation(cfg.rootDir, projectLocation ?? cfg.safari?.projectLocation);
  // A spinner on a terminal only; pipes, CI and --json print what they printed before.
  const spinner = createSpinner({ animate: !json && !dryRun && canAnimate() });
  spinner.start("Creating the Xcode project...");
  let res: Awaited<ReturnType<typeof convertSafariExtension>>;
  try {
    res = await convertSafariExtension({
      outDir: built.outDir,
      appName: appName ?? cfg.safari?.appName ?? String(cfg.manifest.name ?? "Extension"),
      bundleIdentifier: bundleId ?? cfg.safari?.bundleId,
      developmentTeam: developmentTeam ?? cfg.safari?.developmentTeam,
      appIcon: cfg.safari?.appIcon,
      projectLocation: safariProject,
      macOsOnly: macOsOnly || cfg.safari?.macOsOnly,
      forceRegenerate: force || cfg.safari?.forceRegenerate,
      dryRun,
    });
  } finally {
    spinner.stop();
  }
  if (!res.ok || !runSafari || dryRun) {
    if (json) console.log(JSON.stringify(res, null, 2));
    else console.log(res.message);
    if (!res.ok) process.exit(1);
    return;
  }
  spinner.start("Building the app with Xcode (this can take a minute)...");
  let ran: Awaited<ReturnType<typeof runSafariApp>>;
  try {
    ran = await runSafariApp({
      projectLocation: safariProject,
      developmentTeam: developmentTeam ?? cfg.safari?.developmentTeam,
    });
  } finally {
    spinner.stop();
  }
  if (json) console.log(JSON.stringify({ ...res, run: ran }, null, 2));
  else console.log(`${res.message}\n${ran.message}`);
  if (!ran.ok) process.exit(1);
  return;
}
