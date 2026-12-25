// `extkit migrate`: split out of cli.ts.
import { createInterface } from "node:readline/promises";
import { detectSourceFramework, migrateBedframeProject, migrateCrxjsProject, migrateExtensionJsProject, migrateViteWebExtProject, resolveExtensionPackageRoot } from "../../migrate/extensionjs-migrate";
import { formatMigrateReport, migrationFileLists, printReport } from "../ui";
import { migrateBoilerplateProject } from "../../migrate/boilerplate-migrate";
import { migrateParcelProject } from "../../migrate/parcel-migrate";
import { migratePlasmoProject } from "../../compat/plasmo";
import { migrateRollupExtensionProject } from "../../migrate/rollup-ext-migrate";
import { migrateToolboxProject } from "../../migrate/toolbox-migrate";
import { migrateWxtProject } from "../../migrate/wxt-migrate";
import { verifyMigration } from "../../quality/rehearsal";
import { runAgentLoop } from "../../mcp/agent-loop";
import { formatVerification, summarizeVerification } from "../../quality/migrate-verdict";
import { applyOutputDirChoice, askOutputDirChoice, shouldAskOutputDir, sourceOutputDir, type OutputDirChoice } from "../../migrate/migrate-output-dir";
import { applyBunCheckChoice, askBunCheckChoice, projectTscScripts } from "../../migrate/migrate-typecheck";
import type { CliContext } from "./context";

export async function runMigrate(ctx: CliContext): Promise<void> {
  const { targetDir, browser, json, from, write, mv2ToMv3, verify, keepOutputDir, bunCheck, wrapVitePlugins } = ctx;
  const effectiveTargetDir = resolveExtensionPackageRoot(targetDir);
  let sourceFramework = from;
  if (!sourceFramework) {
    const detection = detectSourceFramework(effectiveTargetDir);
    sourceFramework = detection.detected ?? undefined;
    if (!sourceFramework) {
      const hint =
        detection.candidates.length > 1
          ? `Multiple frameworks detected (${detection.candidates.join(", ")})`
          : "Could not auto-detect source framework (wxt, plasmo, or extension.js)";
      if (process.stdin.isTTY) {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const ans = (
            await rl.question(
              `${hint}.\nChoose framework to migrate from [1] wxt  [2] plasmo  [3] extension.js: `,
            )
          )
            .trim()
            .toLowerCase();
          if (ans === "1" || ans === "wxt") sourceFramework = "wxt";
          else if (ans === "2" || ans === "plasmo") sourceFramework = "plasmo";
          else if (ans === "3" || ans === "extension" || ans === "extension.js") {
            sourceFramework = "extension";
          }
        } finally {
          rl.close();
        }
      }
      if (!sourceFramework) {
        console.error(`${hint}. Pass --from wxt|plasmo|extension explicitly.`);
        process.exit(2);
      }
    }
  }
  const cliDryRun = !write;
  // Where the migrated project builds: the old tool's folder, or ExtKit's `dist`. Asked only in a terminal when
  // writing and only when the old folder is a visible one the project may want to keep (see shouldAskOutputDir);
  // otherwise ExtKit's folder, unless --keep-output-dir.
  let outputChoice: OutputDirChoice = keepOutputDir ? "keep" : "switch";
  if (!keepOutputDir && !cliDryRun && process.stdin.isTTY && shouldAskOutputDir(sourceFramework)) {
    outputChoice = await askOutputDirChoice(sourceOutputDir(sourceFramework));
  }
  const res =
    sourceFramework === "plasmo"
      ? await migratePlasmoProject(effectiveTargetDir, { dryRun: cliDryRun })
      : sourceFramework === "crxjs"
        ? await migrateCrxjsProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
        : sourceFramework === "vite-web-extension"
          ? await migrateViteWebExtProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
          : sourceFramework === "bedframe"
            ? await migrateBedframeProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
            : sourceFramework === "webextension-toolbox"
              ? await migrateToolboxProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
              : sourceFramework === "chrome-extension-boilerplate"
                ? await migrateBoilerplateProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
                : sourceFramework === "parcel"
                  ? await migrateParcelProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
                  : sourceFramework === "rollup-chrome-extension"
                    ? await migrateRollupExtensionProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
                    : sourceFramework === "extension"
                      ? await migrateExtensionJsProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
                      : await migrateWxtProject(effectiveTargetDir, { dryRun: cliDryRun, keepOutputDir: outputChoice === "keep", wrapVitePlugins });
  const outputDir = await applyOutputDirChoice(effectiveTargetDir, sourceFramework, outputChoice, cliDryRun);
  // tsc --noEmit scripts: --bun-check / --no-bun-check decide; otherwise a terminal is asked when writing, and anything
  // else only gets a hint in the report.
  let useBunCheck = bunCheck ?? false;
  if (bunCheck === undefined && !cliDryRun && process.stdin.isTTY) {
    const names = await projectTscScripts(effectiveTargetDir);
    if (names.length > 0) useBunCheck = await askBunCheckChoice(names);
  }
  const typecheck = await applyBunCheckChoice(effectiveTargetDir, useBunCheck, cliDryRun);
  const merged = {
    ...res,
    ...migrationFileLists(res, [...outputDir.changedFiles, ...typecheck.changedFiles]),
    warnings: [...((res as { warnings?: string[] }).warnings ?? []), ...outputDir.warnings],
    manualSteps: [...((res as { manualSteps?: string[] }).manualSteps ?? []), ...outputDir.manualSteps, ...typecheck.manualSteps],
  };
  // The package install prints progress without a final newline; start the report on a line of its own.
  if (!json && process.stdout.isTTY) console.log("");
  printReport({ framework: sourceFramework, ...merged }, json, (data, ansi) =>
    formatMigrateReport(sourceFramework!, data, ansi),
  );
  if (verify && !cliDryRun) {
    const verification = await verifyMigration(effectiveTargetDir, { browser, skipMigrate: true });
    // Prepare, build and parity are above. When they hold, the build is also loaded in a browser and the project's own
    // tests run (extkit loop), and the whole thing ends in one verdict.
    const loop = verification.builtOutDir
      ? await runAgentLoop(effectiveTargetDir, { browser, smoke: ctx.smokeFlag ?? "auto", tests: ctx.testsFlag ?? true })
      : undefined;
    const verdict = summarizeVerification(verification, loop);
    if (json) {
      console.log(JSON.stringify({ verification, ...(loop ? { loop } : {}), verdict }, null, 2));
    } else {
      console.log(formatVerification(verification, loop, verdict));
    }
    if (!verdict.passed) process.exit(1);
  }
  return;
}
