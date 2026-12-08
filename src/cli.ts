#!/usr/bin/env bun
import { existsSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import pkg from "../package.json";
import { formatHelp } from "./cli-help";
import { auditExtension, generateReviewerNotes } from "./audit";
import { assertSafeOutDir, buildExtension, findAffectedExtensions, type BuildSessionCache } from "./build";
import { checkWxtProject } from "./check";
import { compareBuildOutputs, inspectEntrypoint, verifyDeterministicBuild } from "./parity";
import { loadConfig, saveProjectDefaults } from "./config";
import { discoverEntrypoints } from "./entrypoints";
import { startDevServer } from "./dev";
import { runDoctor } from "./doctor";
import { initProject, type InitTemplate } from "./init";
import { generateStoreListing } from "./listing";
import { createSubmissionBundle, formatPackFilename, getPackFileExtension, readZipEntry, zipDirectory } from "./pack";
import { rehearseMigration, rehearseUpgrade, runSmokeCheck, verifyMigration } from "./rehearsal";
import { prepareProject } from "./prepare";
import {
  fetchStoreManifest,
  getLastPublishedManifestPath,
  generateStorePublishWorkflow,
  publishExtension,
  saveLastPublishedManifest,
  type PublishTarget,
} from "./publish";
import { startMcpServer } from "./mcp-server";
import { migratePlasmoProject, parsePlasmoTargetSpec } from "./plasmo";
import { migrateWxtProject } from "./wxt-migrate";
import {
  detectSourceFramework,
  migrateBedframeProject,
  migrateCrxjsProject,
  migrateExtensionJsProject,
  migrateViteWebExtProject,
  resolveExtensionPackageRoot,
  type SourceFramework,
} from "./extensionjs-migrate";
import { inspectAgentTools } from "./webmcp";
import { launchExtensionBrowser, runExtension } from "./browser";
import { sendControlCommand, type ControlAction } from "./control-bridge";
import { convertSafariExtension } from "./safari";
import { clearTelemetry, getTelemetryStatus, setTelemetryEnabled } from "./telemetry";
import {
  formatAuditReport,
  formatCheckReport,
  formatDeterminismReport,
  formatDoctorReport,
  formatInitSuccess,
  formatMigrateReport,
  formatParityReport,
  formatSmokeReport,
  printReport,
  runInitWizard,
} from "./cli-ui";
import {
  checkAdapterCompatibility,
  formatCompatCheckReport,
  formatCompatMatrix,
  getCompatibilityMatrix,
  type SupportTier,
} from "./adapters";
import {
  discoverDevices,
  formatDeviceInstallResult,
  formatDevicesReport,
  installOnDevice,
  scaffoldDiagnosticProbeExtension,
  type DevicePlatform,
} from "./devices";
import type { BrowserTarget, ManifestVersion } from "./types";

const rawArgs = Bun.argv.slice(2);
const command = rawArgs[0] ?? "help";

function parseFlags(args: string[], allowUnknown = false) {
  let targetDir = process.cwd();
  const positionals: string[] = [];
  let browser: BrowserTarget | undefined;
  let manifestVersion: ManifestVersion | undefined;
  let open: boolean | string = false;
  let port: number | undefined;
  let prevManifestPath: string | undefined;
  let baselinePath: string | undefined;
  let strict = false;
  let all = false;
  let matrix = false;
  let analyze = false;
  let template: InitTemplate = "vanilla-ts";
  let templateExplicit = false;
  let json = false;
  let tier: SupportTier | undefined;
  let devicePlatform: DevicePlatform | "all" = "all";
  let device: boolean | string = false;
  let checkCompat = false;
  let probe = false;
  let debug = false;
  let mode: "development" | "production" | undefined;
  const filterEntrypoints: string[] = [];
  let target: PublishTarget = "chrome";
  let rawTarget: string | undefined;
  const targetsList: string[] = [];
  let bundleId: string | undefined;
  let developmentTeam: string | undefined;
  let appName: string | undefined;
  let macOsOnly = false;
  let logLevelFilter: string | undefined;
  let logFormatFlag: string | undefined;
  let logLimit: number | undefined;
  let zipPath: string | undefined;
  let fromBuildDir: string | undefined;
  let dryRun = false;
  let poll = false;
  let serve = false;
  let channel: "listed" | "unlisted" | "beta" | undefined;
  let from: SourceFramework | undefined;
  let force = false;
  let allowEscalation = false;
  let againstStore: "chrome" | "firefox" | undefined;
  let write = false;
  let nativeHost = false;
  let fix = false;
  let profile = false;
  let dropConsole = false;
  let mv2ToMv3 = false;
  let vendorVersion: string | undefined;
  let saveDefaults = false;
  let filenameTemplate: string | undefined;
  let reviewerNotes = false;
  let verify = false;
  let affected = false;
  let changedRaw: string | undefined;
  const copyIgnore: string[] = [];
  const compileIgnore: string[] = [];

  const requireValue = (flag: string, idx: number): string => {
    const val = args[idx + 1];
    if (!val || val.startsWith("-")) {
      console.error(`Missing value for ${flag}`);
      process.exit(2);
    }
    return val;
  };

  const validBrowsers = new Set<BrowserTarget>(["chrome", "firefox", "firefox-android", "safari", "edge", "opera"]);
  const validTemplates = new Set<InitTemplate>(["vanilla-ts", "react-ts", "vue-ts", "svelte-ts", "solid-ts", "webmcp", "workflow"]);
  const validTargets = new Set<PublishTarget>(["chrome", "firefox", "edge"]);
  const validChannels = new Set(["listed", "unlisted", "beta"]);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--browser" || arg === "-b") {
      const val = requireValue(arg, i++);
      if (!validBrowsers.has(val as BrowserTarget)) {
        console.error(`Invalid browser "${val}". Expected: ${[...validBrowsers].join(", ")}`);
        process.exit(2);
      }
      browser = val as BrowserTarget;
    } else if (arg === "--mv") {
      const raw = requireValue(arg, i++);
      const v = Number(raw);
      if (v !== 2 && v !== 3) {
        console.error(`Invalid manifest version "${raw}". Expected: 2 or 3`);
        process.exit(2);
      }
      manifestVersion = v;
    } else if (arg === "--open" || arg === "-o") {
      const next = args[i + 1];
      if (next && !next.startsWith("-") && /^(popup|options|sidepanel|newtab|devtools|sandbox)$/.test(next)) {
        open = next;
        i++;
      } else {
        open = true;
      }
    } else if (arg === "--port" || arg === "-p") {
      const raw = requireValue(arg, i++);
      const p = Number(raw);
      if (!Number.isFinite(p) || p <= 0) {
        console.error(`Invalid port "${raw}".`);
        process.exit(2);
      }
      port = p;
    } else if (arg === "--prev") {
      prevManifestPath = resolve(requireValue(arg, i++));
    } else if (arg === "--baseline") {
      baselinePath = resolve(requireValue(arg, i++));
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--all") {
      all = true;
    } else if (arg === "--matrix") {
      matrix = true;
    } else if (arg === "--analyze") {
      analyze = true;
    } else if (arg === "--force" || arg === "-f") {
      force = true;
    } else if (arg === "--template" || arg === "-t") {
      const val = requireValue(arg, i++);
      if (!validTemplates.has(val as InitTemplate)) {
        console.error(`Invalid template "${val}". Expected: ${[...validTemplates].join(", ")}`);
        process.exit(2);
      }
      template = val as InitTemplate;
      templateExplicit = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--targets") {
      const val = requireValue(arg, i++);
      for (const item of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        targetsList.push(item);
      }
    } else if (arg === "--target") {
      const val = requireValue(arg, i++);
      rawTarget = val;
      if (validTargets.has(val as PublishTarget)) {
        target = val as PublishTarget;
      } else if (
        command !== "init" &&
        command !== "compat" &&
        command !== "compatibility" &&
        !(command === "build" && parsePlasmoTargetSpec(val))
      ) {
        console.error(`Invalid publish target "${val}". Expected: ${[...validTargets].join(", ")}`);
        process.exit(2);
      }
    } else if (arg === "--check") {
      checkCompat = true;
    } else if (arg === "--probe") {
      probe = true;
    } else if (arg === "--debug") {
      debug = true;
    } else if (arg === "--bundle-id") {
      bundleId = requireValue(arg, i++);
    } else if (arg === "--team") {
      developmentTeam = requireValue(arg, i++);
    } else if (arg === "--app-name") {
      appName = requireValue(arg, i++);
    } else if (arg === "--macos-only") {
      macOsOnly = true;
    } else if (arg === "--level") {
      logLevelFilter = requireValue(arg, i++);
    } else if (arg === "--format") {
      logFormatFlag = requireValue(arg, i++);
    } else if (arg === "--limit") {
      logLimit = Number(requireValue(arg, i++));
    } else if (arg === "--mode") {
      const val = requireValue(arg, i++);
      if (val !== "development" && val !== "production") {
        console.error(`Invalid --mode "${val}". Expected: development, production`);
        process.exit(2);
      }
      mode = val;
    } else if (arg === "--filter-entrypoint") {
      const val = requireValue(arg, i++);
      for (const item of val.split(",").map((s) => s.trim()).filter(Boolean)) {
        filterEntrypoints.push(item);
      }
    } else if (arg === "--zip") {
      zipPath = resolve(requireValue(arg, i++));
    } else if (arg === "--from-build") {
      fromBuildDir = resolve(requireValue(arg, i++));
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--write") {
      write = true;
    } else if (arg === "--native-host") {
      nativeHost = true;
    } else if (arg === "--fix") {
      fix = true;
    } else if (arg === "--profile") {
      profile = true;
    } else if (arg === "--drop-console") {
      dropConsole = true;
    } else if (arg === "--mv2-to-mv3") {
      mv2ToMv3 = true;
    } else if (arg === "--vendor-version") {
      vendorVersion = requireValue(arg, i++);
    } else if (arg === "--save") {
      saveDefaults = true;
    } else if (arg === "--filename") {
      filenameTemplate = requireValue(arg, i++);
    } else if (arg === "--copy-ignore") {
      copyIgnore.push(requireValue(arg, i++));
    } else if (arg === "--compile-ignore") {
      compileIgnore.push(requireValue(arg, i++));
    } else if (arg === "--reviewer-notes") {
      reviewerNotes = true;
    } else if (arg === "--verify") {
      verify = true;
    } else if (arg === "--affected") {
      affected = true;
    } else if (arg === "--changed") {
      changedRaw = requireValue(arg, i++);
    } else if (arg === "--allow-escalation") {
      allowEscalation = true;
    } else if (arg === "--against-store") {
      const val = requireValue(arg, i++);
      if (val !== "chrome" && val !== "firefox") {
        console.error(`Invalid --against-store "${val}". Expected: chrome, firefox`);
        process.exit(2);
      }
      againstStore = val;
    } else if (arg === "--poll") {
      poll = true;
    } else if (arg === "--tier") {
      const val = Number(requireValue(arg, i++));
      if (val !== 1 && val !== 2 && val !== 3 && val !== 4) {
        console.error(`Invalid --tier "${val}". Expected: 1, 2, 3, or 4`);
        process.exit(2);
      }
      tier = val as SupportTier;
    } else if (arg === "--platform") {
      const val = requireValue(arg, i++).toLowerCase();
      if (val !== "android" && val !== "ios" && val !== "harmonyos" && val !== "all") {
        console.error(`Invalid --platform "${val}". Expected: android, ios, harmonyos, all`);
        process.exit(2);
      }
      devicePlatform = val;
    } else if (arg === "--device") {
      const next = args[i + 1];
      if (next && !next.startsWith("-")) {
        device = next;
        i++;
      } else {
        device = true;
      }
    } else if (arg === "--serve") {
      serve = true;
    } else if (arg === "--channel") {
      const val = requireValue(arg, i++);
      if (!validChannels.has(val)) {
        console.error(`Invalid channel "${val}". Expected: listed, unlisted, beta`);
        process.exit(2);
      }
      channel = val as "listed" | "unlisted" | "beta";
    } else if (arg === "--from") {
      const f = requireValue(arg, i++).toLowerCase();
      if (
        f === "wxt" ||
        f === "plasmo" ||
        f === "extension" ||
        f === "crxjs" ||
        f === "vite-web-extension" ||
        f === "bedframe"
      ) {
        from = f;
      } else if (f === "extension.js" || f === "extensionjs") from = "extension";
      else {
        console.error(`Invalid --from "${f}". Expected: wxt, plasmo, extension, crxjs, vite-web-extension, bedframe`);
        process.exit(2);
      }
    } else if (arg.startsWith("-")) {
      if (!allowUnknown) {
        console.error(`Unknown flag: ${arg}`);
        process.exit(2);
      }
    } else {
      positionals.push(arg);
      targetDir = resolve(arg);
    }
  }
  return {
    targetDir,
    positionals,
    browser,
    manifestVersion,
    open,
    port,
    prevManifestPath,
    baselinePath,
    strict,
    all,
    matrix,
    analyze,
    template,
    templateExplicit,
    json,
    tier,
    devicePlatform,
    device,
    checkCompat,
    probe,
    debug,
    mode,
    filterEntrypoints,
    target,
    rawTarget,
    targetsList,
    bundleId,
    developmentTeam,
    appName,
    macOsOnly,
    logLevelFilter,
    logFormatFlag,
    logLimit,
    zipPath,
    fromBuildDir,
    dryRun,
    poll,
    serve,
    channel,
    from,
    force,
    allowEscalation,
    againstStore,
    write,
    nativeHost,
    fix,
    profile,
    dropConsole,
    mv2ToMv3,
    vendorVersion,
    saveDefaults,
    filenameTemplate,
    copyIgnore,
    compileIgnore,
    reviewerNotes,
    verify,
    affected,
    changedRaw,
  };
}

const wantsHelp =
  command === "help" ||
  command === "--help" ||
  command === "-h" ||
  rawArgs.includes("--help") ||
  rawArgs.includes("-h");
const isPassthrough = command === "test" || wantsHelp;
const {
  targetDir,
  positionals,
  browser,
  manifestVersion,
  open,
  port,
  prevManifestPath,
  baselinePath,
  strict,
  all,
  matrix,
  analyze,
  template,
  templateExplicit,
  json,
  tier,
  devicePlatform,
  device,
  checkCompat,
  probe,
  debug,
  mode,
  filterEntrypoints,
  target,
  rawTarget,
  targetsList,
  bundleId,
  developmentTeam,
  appName,
  macOsOnly,
  logLevelFilter,
  logFormatFlag,
  logLimit,
  zipPath,
  fromBuildDir,
  dryRun,
  poll,
  serve,
  channel,
  from,
  force,
  allowEscalation,
  againstStore,
  write,
  nativeHost,
  fix,
  profile,
  dropConsole,
  mv2ToMv3,
  vendorVersion,
  saveDefaults,
  filenameTemplate,
  copyIgnore,
  compileIgnore,
  reviewerNotes,
  verify,
  affected,
  changedRaw,
} = parseFlags(rawArgs.slice(1), isPassthrough);

switch (wantsHelp ? "help" : command) {
  case "init": {
    let initDir = targetDir;
    let initTemplate = template;
    let initNativeHost = nativeHost;
    if (
      process.stdin.isTTY &&
      process.stdout.isTTY &&
      positionals.length === 0 &&
      !templateExplicit &&
      !nativeHost &&
      !json
    ) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const wizard = await runInitWizard({
          defaultDir: ".",
          defaultTemplate: template,
          defaultNativeHost: nativeHost,
          ask: (prompt) => rl.question(prompt),
        });
        initDir = resolve(wizard.dir);
        initTemplate = wizard.template;
        initNativeHost = wizard.nativeHost;
      } finally {
        rl.close();
      }
    }
    const res = await initProject(initDir, initTemplate, {
      force,
      nativeHost: initNativeHost,
      target: rawTarget,
    });
    printReport(res, json, (data, ansi) => formatInitSuccess(data, ansi));
    break;
  }
  case "dev": {
    if (saveDefaults) {
      const savedPath = await saveProjectDefaults(targetDir, {
        ...(browser ? { browser } : {}),
        ...(manifestVersion ? { manifestVersion } : {}),
        ...(vendorVersion ? { vendorVersion } : {}),
        ...(dropConsole ? { dropConsole: true } : {}),
        ...(copyIgnore.length > 0 ? { copyIgnore } : {}),
        ...(compileIgnore.length > 0 ? { compileIgnore } : {}),
      });
      console.log(`[extkit] Saved defaults to ${savedPath}`);
    }
    const dev = await startDevServer(targetDir, { browser, manifestVersion, open, port, device });
    console.log(
      `[extkit dev] watching ${targetDir} (ws://127.0.0.1:${dev.port}/__extkit_reload)${
        dev.browserPid ? ` | browser pid ${dev.browserPid}` : ""
      }`,
    );
    process.on("SIGINT", () => {
      dev.stop();
      process.exit(0);
    });
    break;
  }
  case "build": {
    if (saveDefaults) {
      const savedPath = await saveProjectDefaults(targetDir, {
        ...(browser ? { browser } : {}),
        ...(manifestVersion ? { manifestVersion } : {}),
        ...(vendorVersion ? { vendorVersion } : {}),
        ...(dropConsole ? { dropConsole: true } : {}),
        ...(copyIgnore.length > 0 ? { copyIgnore } : {}),
        ...(compileIgnore.length > 0 ? { compileIgnore } : {}),
      });
      console.log(`[extkit] Saved defaults to ${savedPath}`);
    }
    const explicitTargetSpecs =
      targetsList.length > 0
        ? targetsList
        : rawTarget && parsePlasmoTargetSpec(rawTarget)
          ? [rawTarget]
          : undefined;
    const configTargets =
      !matrix && !all && !browser && !manifestVersion && !explicitTargetSpecs
        ? (await loadConfig(targetDir, { mode })).targets
        : undefined;
    const activeTargetSpecs = explicitTargetSpecs ?? configTargets;
    const runs: Array<{ b?: BrowserTarget; mv?: ManifestVersion }> = activeTargetSpecs?.length
      ? activeTargetSpecs.map((spec) => {
          const parsed = parsePlasmoTargetSpec(spec);
          if (!parsed) {
            console.error(`Invalid target "${spec}". Expected e.g. chrome-mv3, firefox-mv2.`);
            process.exit(2);
          }
          return { b: parsed.browser, mv: parsed.manifestVersion ?? manifestVersion };
        })
      : matrix
        ? [
            { b: "chrome", mv: 3 },
            { b: "chrome", mv: 2 },
            { b: "firefox", mv: 3 },
            { b: "firefox", mv: 2 },
            { b: "safari", mv: 3 },
          ]
        : all
          ? [
              { b: "chrome", mv: manifestVersion },
              { b: "firefox", mv: manifestVersion },
              { b: "safari", mv: manifestVersion },
            ]
          : [{ b: browser, mv: manifestVersion }];

    const sessionCache: BuildSessionCache = {
      entrypointsByDir: new Map(),
      tailwindPlugins: new Map(),
      autoFrameworks: new Map(),
    };
    const buildTargets = affected
      ? (() => {
          let changedList = changedRaw ? changedRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
          if (changedList.length === 0) {
            const gitRes = Bun.spawnSync(["git", "diff", "--name-only", "HEAD"], { cwd: targetDir });
            if (gitRes.exitCode === 0) {
              changedList = new TextDecoder().decode(gitRes.stdout).split(/\r?\n/).filter(Boolean);
            }
          }
          const impacted = findAffectedExtensions(targetDir, changedList);
          return impacted.length > 0 ? impacted : [targetDir];
        })()
      : [targetDir];
    for (const extRoot of buildTargets) {
      for (const { b, mv } of runs) {
        const result = await buildExtension(extRoot, {
          browser: b,
          vendorVersion,
          manifestVersion: mv,
          dropConsole: dropConsole ? true : undefined,
          ...(copyIgnore.length > 0 ? { copyIgnore } : {}),
          ...(compileIgnore.length > 0 ? { compileIgnore } : {}),
          ...(filterEntrypoints.length > 0 ? { filterEntrypoints } : {}),
          ...(debug ? { debug: true } : {}),
          ...(mode ? { mode } : {}),
          sessionCache,
        });
        console.log(
          `extkit build (${b ?? "default"}${mv ? ` mv${mv}` : ""}) complete in ${result.durationMs}ms -> ${result.outDir} (${result.outputs.length} files)`,
        );
      if (analyze) {
        let total = 0;
        const rows = result.outputs.map((p) => {
          const size = Bun.file(p).size;
          total += size;
          return { file: p.slice(result.outDir.length + 1).replaceAll("\\", "/"), bytes: size };
        });
        rows.sort((a, b) => b.bytes - a.bytes);
        for (const r of rows) {
          console.log(`  ${(r.bytes / 1024).toFixed(2).padStart(7)} KB  ${r.file}`);
        }
        console.log(`  Total: ${(total / 1024).toFixed(2)} KB`);
        const popupAssets = rows.filter((r) => /popup|\.css$|\.js$/i.test(r.file));
        const popupJsKb = popupAssets.filter((r) => r.file.endsWith(".js") && /popup|chunks\//.test(r.file)).reduce((s, r) => s + r.bytes, 0) / 1024;
        const popupCssKb = popupAssets.filter((r) => r.file.endsWith(".css")).reduce((s, r) => s + r.bytes, 0) / 1024;
        if (result.stageTimings) {
          const st = result.stageTimings;
          console.log(
            `  Stages: config=${st.configMs}ms, discover=${st.discoverMs}ms, passes=${st.passesMs}ms, assets=${st.assetsAndIconsMs}ms, manifest=${st.manifestMs}ms, swap=${st.swapMs}ms`,
          );
          if (st.skippedPasses.length > 0) {
            console.log(`  Skipped passes: ${st.skippedPasses.join(", ")}`);
          }
        }
        if (result.pluginReport?.length) {
          for (const pr of result.pluginReport) {
            console.log(`  Pass [${pr.pass}] (${pr.backend}): ${pr.plugins.join(", ") || "none"}`);
          }
        }
        console.log(`  UI payload estimate: JS=${popupJsKb.toFixed(2)} KB, CSS=${popupCssKb.toFixed(2)} KB`);
      }
    }
    }
    break;
  }
  case "pack": {
    let packOutDir: string;
    let effectiveBrowser: BrowserTarget;
    if (fromBuildDir) {
      packOutDir = fromBuildDir;
      if (!existsSync(join(packOutDir, "manifest.json"))) {
        console.error(`Missing manifest.json in --from-build directory: ${packOutDir}`);
        process.exit(1);
      }
      const cfg = await loadConfig(targetDir, { browser, manifestVersion });
      effectiveBrowser = browser ?? cfg.browser;
    } else {
      const built = await buildExtension(targetDir, {
        browser,
        vendorVersion,
        manifestVersion,
        ...(copyIgnore.length > 0 ? { copyIgnore } : {}),
        ...(compileIgnore.length > 0 ? { compileIgnore } : {}),
      });
      packOutDir = built.outDir;
      effectiveBrowser = built.browser;
    }
    const scopedLastPub = getLastPublishedManifestPath(targetDir, effectiveBrowser);
    const legacyLastPub = getLastPublishedManifestPath(targetDir);
    const effectivePrev =
      prevManifestPath ??
      (existsSync(scopedLastPub) ? scopedLastPub : existsSync(legacyLastPub) ? legacyLastPub : undefined);
    const audit = await auditExtension(targetDir, {
      browser: effectiveBrowser,
      manifestVersion,
      prevManifestPath: effectivePrev,
      manifestPath: join(packOutDir, "manifest.json"),
    });
    const blockingErrors = audit.findings.filter(
      (f) =>
        f.level === "error" &&
        !(
          allowEscalation &&
          (f.code === "HOST_PERMISSION_ESCALATION" || f.code === "PERMISSION_ESCALATION")
        ),
    );
    if (blockingErrors.length > 0 || (!allowEscalation && audit.escalatedPermissions.length > 0)) {
      console.error(JSON.stringify(audit, null, 2));
      console.error(
        audit.escalatedPermissions.length > 0 && !allowEscalation
          ? "extkit pack blocked due to permission escalation. Pass --allow-escalation to override."
          : "extkit pack blocked due to audit errors.",
      );
      process.exit(1);
    }
    const ext = getPackFileExtension(effectiveBrowser);
    let outZip: string;
    if (zipPath) {
      outZip = zipPath;
    } else if (filenameTemplate) {
      const manifestJson = (await Bun.file(join(packOutDir, "manifest.json")).json()) as {
        name?: string;
        version?: string;
      };
      const fileName = formatPackFilename(filenameTemplate, {
        name: manifestJson.name ?? "extension",
        version: manifestJson.version ?? "0.1.0",
        vendor: effectiveBrowser,
        ext,
      });
      outZip = resolve(targetDir, "dist", fileName);
    } else {
      outZip = `${packOutDir}.${ext}`;
    }
    await zipDirectory(packOutDir, outZip);
    console.log(`extkit pack complete -> ${outZip}`);
    break;
  }
  case "test": {
    const bunTestArgs: string[] = [];
    let testBrowser = browser;
    let testCwd = process.cwd();
    const rest = rawArgs.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if ((arg === "--browser" || arg === "-b") && rest[i + 1]) {
        testBrowser = rest[++i] as typeof browser;
      } else if (arg.startsWith("--browser=")) {
        testBrowser = arg.slice("--browser=".length) as typeof browser;
      } else if (!arg.startsWith("-") && i === 0 && existsSync(resolve(arg)) && statSync(resolve(arg)).isDirectory()) {
        testCwd = resolve(arg);
      } else {
        bunTestArgs.push(arg);
      }
    }
    const testGlob = new Bun.Glob("**/*.{test,spec}.{ts,tsx,js,jsx,mts,mjs}");
    let hasTestFile = false;
    for await (const rel of testGlob.scan({ cwd: testCwd, onlyFiles: true })) {
      if (!rel.includes("node_modules") && !rel.startsWith("dist/")) {
        hasTestFile = true;
        break;
      }
    }
    if (!hasTestFile) {
      const scaffoldPath = join(testCwd, "test", "extension.test.ts");
      await mkdir(join(testCwd, "test"), { recursive: true });
      await Bun.write(
        scaffoldPath,
        `import { expect, test } from "bun:test";
import { launchTestExtension } from "extkitjs";

test("extension boots and service worker evaluates", async () => {
  const ext = await launchTestExtension();
  try {
    const page = await ext.openPage("about:blank");
    const title = await page.evaluate(() => document.title);
    expect(typeof title).toBe("string");
    const hasRuntime = await ext.serviceWorker.evaluate(() => typeof chrome !== "undefined" || typeof browser !== "undefined");
    expect(hasRuntime).toBe(true);
    await page.close();
  } finally {
    await ext.close();
  }
});
`,
      );
      console.log(`[extkit test] Scaffolded starter E2E test -> ${scaffoldPath}`);
    }
    const proc = Bun.spawn([process.execPath, "test", ...bunTestArgs], {
      cwd: testCwd,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        EXTKIT_ROOT_DIR: testCwd,
        ...(testBrowser ? { EXTKIT_TEST_BROWSER: testBrowser } : {}),
      },
    });
    process.exit(await proc.exited);
  }
  case "publish": {
    if (rawArgs.includes("--init-ci")) {
      const wf = await generateStorePublishWorkflow({ rootDir: targetDir, write: true });
      console.log(`[extkit publish] Generated store publish GitHub Action -> ${wf.path}`);
      break;
    }
    let resolvedZipPath = zipPath;
    if (!resolvedZipPath) {
      // Build + pack automatically when no --zip is supplied, so `extkit publish`
      // is reachable without a separate build/pack step (closes the B12 gap).
      const pubBrowser: BrowserTarget = target === "firefox" ? "firefox" : "chrome";
      const buildRes = await buildExtension(targetDir, { browser: pubBrowser, manifestVersion });
      const ext = pubBrowser === "firefox" ? "xpi" : "zip";
      resolvedZipPath = `${buildRes.outDir}.${ext}`;
      await zipDirectory(buildRes.outDir, resolvedZipPath);
      console.log(`[extkit publish] built + packed -> ${resolvedZipPath}`);
    }
    const firefoxCreds =
      target === "firefox"
        ? {
            addonId: process.env.AMO_ADDON_ID ?? "",
            jwtIssuer: process.env.AMO_JWT_ISSUER ?? "",
            jwtSecret: process.env.AMO_JWT_SECRET ?? "",
          }
        : undefined;
    const scopedLastPub = getLastPublishedManifestPath(targetDir, target, channel);
    const legacyLastPub = getLastPublishedManifestPath(targetDir);
    const storePrev = againstStore
      ? await fetchStoreManifest({ rootDir: targetDir, target: againstStore, firefox: firefoxCreds })
      : undefined;
    const effectivePrev =
      storePrev ??
      prevManifestPath ??
      (existsSync(scopedLastPub) ? scopedLastPub : existsSync(legacyLastPub) ? legacyLastPub : undefined);
    const audit = await auditExtension(targetDir, {
      browser: target === "firefox" ? "firefox" : "chrome",
      manifestVersion,
      prevManifestPath: effectivePrev,
      archivePath: resolvedZipPath,
    });
    const blockingErrors = audit.findings.filter(
      (f) =>
        f.level === "error" &&
        !(
          allowEscalation &&
          (f.code === "HOST_PERMISSION_ESCALATION" || f.code === "PERMISSION_ESCALATION")
        ),
    );
    if (blockingErrors.length > 0 || (!allowEscalation && audit.escalatedPermissions.length > 0)) {
      console.error(JSON.stringify(audit, null, 2));
      console.error(
        audit.escalatedPermissions.length > 0 && !allowEscalation
          ? "extkit publish blocked due to permission escalation. Pass --allow-escalation to override."
          : "extkit publish blocked due to audit errors.",
      );
      process.exit(1);
    }
    const res = await publishExtension({
      target,
      archivePath: resolvedZipPath!,
      dryRun,
      poll,
      channel,
      chrome:
        target === "chrome"
          ? {
              extensionId: process.env.CWS_EXTENSION_ID ?? "",
              clientId: process.env.CWS_CLIENT_ID ?? "",
              clientSecret: process.env.CWS_CLIENT_SECRET ?? "",
              refreshToken: process.env.CWS_REFRESH_TOKEN ?? "",
            }
          : undefined,
      firefox: firefoxCreds,
      edge:
        target === "edge"
          ? {
              productId: process.env.EDGE_PRODUCT_ID ?? "",
              clientId: process.env.EDGE_CLIENT_ID ?? "",
              apiKey: process.env.EDGE_API_KEY ?? "",
            }
          : undefined,
    });
    if (!dryRun && (res.status === "published" || res.status === "in_review")) {
      const archiveManifest = resolvedZipPath ? await readZipEntry(resolvedZipPath, "manifest.json") : null;
      if (archiveManifest) {
        await saveLastPublishedManifest(targetDir, archiveManifest, target, channel);
      } else {
        const cfg = await loadConfig(targetDir, { browser: target === "firefox" ? "firefox" : "chrome", manifestVersion });
        await saveLastPublishedManifest(targetDir, join(cfg.outDir, "manifest.json"), target, channel);
      }
    }
    console.log(JSON.stringify(res, null, 2));
    break;
  }
  case "audit": {
    const report = await auditExtension(targetDir, {
      browser,
      manifestVersion,
      prevManifestPath,
      strict,
      baselinePath,
      fix,
    });
    printReport(report, json, (data, ansi) => formatAuditReport(data, ansi));
    if (reviewerNotes) {
      const notes = generateReviewerNotes(report);
      const notesPath = join(targetDir, "REVIEWER_NOTES.md");
      await Bun.write(notesPath, notes);
      console.log(`Wrote reviewer notes -> ${notesPath}`);
    }
    if (!report.ok) process.exit(1);
    break;
  }
  case "doctor": {
    const report = await runDoctor(targetDir, { browser, manifestVersion });
    printReport(report, json, (data, ansi) => formatDoctorReport(data, ansi));
    if (!report.ok) process.exit(1);
    break;
  }
  case "env": {
    const cfg = await loadConfig(targetDir, { browser, manifestVersion });
    const entrypoints = await discoverEntrypoints(cfg.entrypointsDir);
    console.log(
      JSON.stringify(
        {
          rootDir: cfg.rootDir,
          srcDir: cfg.srcDir,
          entrypointsDir: cfg.entrypointsDir,
          outDir: cfg.outDir,
          browser: cfg.browser,
          manifestVersion: cfg.manifestVersion,
          bundler: cfg.bundler,
          minify: cfg.minify,
          dropConsole: cfg.dropConsole,
          entrypoints: entrypoints.map((e) => ({ kind: e.kind, name: e.name, inputPath: e.inputPath })),
        },
        null,
        2,
      ),
    );
    break;
  }
  case "clean": {
    const cfg = await loadConfig(targetDir, { browser, manifestVersion });
    assertSafeOutDir(cfg.outDir, cfg.rootDir, cfg.srcDir);
    await rm(cfg.outDir, { recursive: true, force: true });
    const cleaned = [cfg.outDir];
    if (profile || all) {
      for (const b of ["chrome", "firefox", "safari", "firefox-android"]) {
        const pDir = join(cfg.rootDir, ".extkit", `profile-${b}`);
        if (existsSync(pDir)) {
          await rm(pDir, { recursive: true, force: true });
          cleaned.push(pDir);
        }
      }
    }
    console.log(JSON.stringify({ cleaned }, null, 2));
    break;
  }
  case "prepare": {
    const res = await prepareProject(targetDir, { browser, manifestVersion });
    console.log(`extkit prepare complete -> ${res.extkitDir}`);
    break;
  }
  case "listing": {
    const res = await generateStoreListing(targetDir, { browser, manifestVersion, write });
    console.log(write ? `Wrote store listing -> ${res.outPath}` : res.markdown);
    break;
  }
  case "mcp": {
    if (serve) {
      await startMcpServer(targetDir);
      break;
    }
    const cfg = await loadConfig(targetDir, { browser, manifestVersion });
    const tools = await inspectAgentTools(cfg.srcDir);
    console.log(JSON.stringify({ count: tools.length, tools }, null, 2));
    break;
  }
  case "check": {
    const report = await checkWxtProject(targetDir);
    printReport(report, json, (data, ansi) => formatCheckReport(data, ansi));
    if (!report.ready) process.exit(1);
    break;
  }
  case "inspect": {
    const query = positionals[0];
    if (!query) {
      console.error("Usage: extkit inspect <entrypoint> [dir]");
      process.exit(2);
    }
    const dir = positionals[1] ? resolve(positionals[1]) : process.cwd();
    const info = await inspectEntrypoint(dir, query, { browser, manifestVersion });
    console.log(JSON.stringify(info, null, 2));
    break;
  }
  case "parity": {
    const expectedDir = positionals[0];
    if (!expectedDir) {
      console.error("Usage: extkit parity <wxtOutDir> [extkitOutDir]");
      process.exit(2);
    }
    const actualDir =
      positionals[1] ?? (await loadConfig(process.cwd(), { browser, manifestVersion })).outDir;
    const report = await compareBuildOutputs(expectedDir, actualDir);
    printReport(report, json, (data, ansi) => formatParityReport(data, ansi));
    if (!report.compatible) process.exit(1);
    break;
  }
  case "rehearse": {
    const expectedDir = positionals[0];
    const actualDir = positionals[1];
    if (!expectedDir || !actualDir) {
      console.error("Usage: extkit rehearse <wxtOutDir> <extkitOutDir> [--browser chrome|firefox]");
      process.exit(2);
    }
    const report = await rehearseMigration(expectedDir, actualDir, { browser });
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exit(1);
    break;
  }
  case "upgrade-rehearse": {
    const prevDir = positionals[0];
    const nextDir = positionals[1];
    if (!prevDir || !nextDir) {
      console.error("Usage: extkit upgrade-rehearse <prevOutDir> <nextOutDir> [--browser chrome|firefox]");
      process.exit(2);
    }
    const report = await rehearseUpgrade(prevDir, nextDir, { browser });
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exit(1);
    break;
  }
  case "bundle": {
    let resolvedArchive = zipPath;
    let effectiveBrowser = browser;
    if (!resolvedArchive) {
      const built = await buildExtension(targetDir, {
        browser,
        vendorVersion,
        manifestVersion,
        ...(copyIgnore.length > 0 ? { copyIgnore } : {}),
        ...(compileIgnore.length > 0 ? { compileIgnore } : {}),
      });
      effectiveBrowser = built.browser;
      const ext = effectiveBrowser === "firefox" || effectiveBrowser === "firefox-android" ? "xpi" : "zip";
      resolvedArchive = `${built.outDir}.${ext}`;
      await zipDirectory(built.outDir, resolvedArchive);
    }
    const bundle = await createSubmissionBundle({
      rootDir: targetDir,
      archivePath: resolvedArchive,
      browser: effectiveBrowser,
      prevManifestPath,
    });
    console.log(JSON.stringify(bundle, null, 2));
    break;
  }
  case "migrate": {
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
    const res =
      sourceFramework === "plasmo"
        ? await migratePlasmoProject(effectiveTargetDir, { dryRun: cliDryRun })
        : sourceFramework === "crxjs"
          ? await migrateCrxjsProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
          : sourceFramework === "vite-web-extension"
            ? await migrateViteWebExtProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
            : sourceFramework === "bedframe"
              ? await migrateBedframeProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
              : sourceFramework === "extension"
                ? await migrateExtensionJsProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
                : await migrateWxtProject(effectiveTargetDir, { dryRun: cliDryRun });
    printReport({ framework: sourceFramework, ...res }, json, (data, ansi) =>
      formatMigrateReport(sourceFramework!, data, ansi),
    );
    if (verify && !cliDryRun) {
      const verification = await verifyMigration(effectiveTargetDir, { browser, skipMigrate: true });
      console.log(JSON.stringify({ verification }, null, 2));
      if (!verification.passed) process.exit(1);
    }
    break;
  }
  case "smoke": {
    const builtDir = existsSync(join(targetDir, "manifest.json"))
      ? targetDir
      : (await buildExtension(targetDir, { browser, manifestVersion })).outDir;
    const smoke = await runSmokeCheck(builtDir, { browser });
    printReport(smoke, json, (data, ansi) => formatSmokeReport(data, ansi));
    if (!smoke.passed) process.exit(1);
    break;
  }
  case "verify-determinism": {
    const det = await verifyDeterministicBuild(targetDir, { browser, manifestVersion });
    printReport(det, json, (data, ansi) => formatDeterminismReport(data, ansi));
    if (!det.deterministic) process.exit(1);
    break;
  }
  case "compat":
  case "compatibility": {
    if (probe) {
      const outDir = positionals[0] ? resolve(positionals[0]) : resolve(process.cwd(), "dist", "extkit-probe");
      const probeRes = await scaffoldDiagnosticProbeExtension(outDir, { browser });
      printReport(probeRes, json, (d) => `Scaffolded diagnostic probe extension -> ${d.outDir}`);
      break;
    }
    if (checkCompat) {
      const checkRes = await checkAdapterCompatibility(targetDir, {
        target: rawTarget ?? positionals[0],
        browser,
        manifestVersion,
      });
      printReport(checkRes, json, (data, ansi) => formatCompatCheckReport(data, ansi));
      if (!checkRes.compatible) process.exit(1);
      break;
    }
    const report = getCompatibilityMatrix({ target: rawTarget ?? positionals[0], tier });
    printReport(report, json, (data, ansi) => formatCompatMatrix(data, ansi));
    break;
  }
  case "devices": {
    const report = await discoverDevices({ platform: devicePlatform });
    printReport(report, json, (data, ansi) => formatDevicesReport(data, ansi));
    break;
  }
  case "install": {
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
    break;
  }
  case "safari": {
    const cfg = await loadConfig(targetDir, { browser: "safari", manifestVersion });
    const built = existsSync(join(cfg.outDir, "manifest.json"))
      ? { outDir: cfg.outDir }
      : await buildExtension(targetDir, { browser: "safari", manifestVersion });
    const res = await convertSafariExtension({
      outDir: built.outDir,
      appName: appName ?? cfg.safari?.appName ?? String(cfg.manifest.name ?? "Extension"),
      bundleIdentifier: bundleId ?? cfg.safari?.bundleId,
      developmentTeam: developmentTeam ?? cfg.safari?.developmentTeam,
      appIcon: cfg.safari?.appIcon,
      macOsOnly: macOsOnly || cfg.safari?.macOsOnly,
      forceRegenerate: force || cfg.safari?.forceRegenerate,
      dryRun,
    });
    if (json) console.log(JSON.stringify(res, null, 2));
    else console.log(res.message);
    if (!res.ok) process.exit(1);
    break;
  }
  case "start": {
    const cfg = await loadConfig(targetDir, { browser, manifestVersion });
    const built = await buildExtension(targetDir, { browser, manifestVersion, mode: "production" });
    const proc = await launchExtensionBrowser(cfg.rootDir, built.outDir, built.browser, undefined, {
      webExt: cfg.webExt,
      companionExtensions: cfg.companionExtensions,
    });
    if (!proc) {
      await runExtension(built.outDir, { browser: built.browser });
    }
    break;
  }
  case "preview": {
    const built = await buildExtension(targetDir, { browser, manifestVersion, mode: "production" });
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: port ?? 0,
      async fetch(req) {
        const reqPath = new URL(req.url).pathname.replace(/^\/+/, "") || "manifest.json";
        const file = Bun.file(join(built.outDir, reqPath));
        if (await file.exists()) return new Response(file);
        return new Response("Not found", { status: 404 });
      },
    });
    console.log(`[extkit preview] Serving ${built.outDir} at http://127.0.0.1:${srv.port}/`);
    if (json) console.log(JSON.stringify({ outDir: built.outDir, url: `http://127.0.0.1:${srv.port}/` }, null, 2));
    break;
  }
  case "capabilities": {
    const matrixReport = getCompatibilityMatrix({ target: rawTarget ?? positionals[0], tier });
    const caps = {
      version: pkg.version,
      bun: Bun.version,
      adapters: matrixReport,
      controlBridge: {
        actions: ["status", "ping", "reload", "navigate", "eval", "open", "act", "storage", "logs", "logs:clear"],
        logFormats: ["pretty", "json", "ndjson"],
      },
      features: {
        polyfillGlobal: true,
        hashContentScripts: true,
        foldersOverride: true,
        companionExtensions: true,
        telemetry: true,
        safariConverter: true,
      },
    };
    console.log(JSON.stringify(caps, null, 2));
    break;
  }
  case "reload":
  case "navigate":
  case "eval":
  case "open":
  case "act":
  case "logs":
  case "storage": {
    const action = command as ControlAction;
    const payload: Record<string, unknown> = {};
    if (action === "navigate" || action === "open") payload.url = positionals[0] ?? "";
    else if (action === "eval") payload.expression = positionals.join(" ");
    else if (action === "logs") {
      if (logLevelFilter) payload.level = logLevelFilter;
      if (logLimit) payload.limit = logLimit;
    } else if (action === "storage") {
      payload.op = positionals[0] ?? "get";
      payload.key = positionals[1];
      payload.value = positionals[2];
    }
    const res = await sendControlCommand(targetDir, action, payload);
    if (action === "logs" && (logFormatFlag === "ndjson")) {
      for (const entry of ((res.result as any)?.entries ?? [])) {
        console.log(JSON.stringify(entry));
      }
    } else if (json || logFormatFlag === "json") {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(JSON.stringify(res));
    }
    if (!res.ok) process.exit(1);
    break;
  }
  case "telemetry": {
    const sub = positionals[0] ?? "status";
    if (sub === "enable") await setTelemetryEnabled(true, targetDir);
    else if (sub === "disable") await setTelemetryEnabled(false, targetDir);
    else if (sub === "clear") await clearTelemetry(targetDir);
    const status = await getTelemetryStatus(targetDir);
    if (json) console.log(JSON.stringify(status, null, 2));
    else console.log(`Telemetry ${status.enabled ? "enabled" : "disabled"} (${status.eventCount} local events) at ${status.path}`);
    break;
  }
  case "version":
  case "--version":
  case "-v":
    console.log(`extkit v${pkg.version}`);
    break;
  case "help": {
    console.log(formatHelp());
    break;
  }
  default:
    console.error(`Unknown command: "${command}". Run \`extkit --help\` for usage.`);
    process.exit(2);
}
