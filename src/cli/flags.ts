// Command-line flag parsing for the extkit CLI. Split out of cli.ts.
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { SupportTier } from "../browsers/adapters";
import type { DevicePlatform } from "../browsers/devices";
import type { SourceFramework } from "../migrate/extensionjs-migrate";
import type { InitTemplate } from "../project/init";
import { parsePlasmoTargetSpec } from "../compat/plasmo";
import type { PublishTarget } from "../publish";
import type { BrowserTarget, ManifestVersion } from "../types";
/**
 * Commands whose first positionals are arguments, not the project folder
 * (`navigate <url>`, `eval <expression>`, `storage get <key>`, `telemetry enable`).
 * The number is how many leading positionals belong to the command. A project folder may follow.
 */
const LEADING_ARGS: Record<string, number> = { navigate: 1, open: 1, telemetry: 1 };
/** Same idea, but the arguments are open-ended, so only an existing folder at the end is a project folder. */
const OPEN_ENDED_ARGS = new Set(["eval", "storage"]);

const SINGLE_FOLDER_COMMANDS = new Set(["build", "dev", "init", "pack", "doctor", "audit", "prepare", "clean", "start", "preview", "smoke", "perf"]);

function isDirectory(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Picks the project folder out of the positionals for a command that takes its own arguments first. */
export function projectDirFromPositionals(command: string, positionals: string[]): string | undefined {
  const leading = LEADING_ARGS[command];
  if (leading !== undefined) return positionals.length > leading ? resolve(positionals[positionals.length - 1]!) : undefined;
  if (OPEN_ENDED_ARGS.has(command)) {
    const last = positionals[positionals.length - 1];
    return positionals.length > 1 && last !== undefined && isDirectory(resolve(last)) ? resolve(last) : undefined;
  }
  return undefined;
}

/**
 * `--name=value` becomes `--name value`, and what follows a bare `--` is kept as it is (never read as a flag), so
 * `extkit eval -- -1` works. The flags that already read `=` themselves (the browser binaries) are left alone.
 */
export function normalizeFlagArgs(argv: string[]): { args: string[]; afterDoubleDash: string[] } {
  const args: string[] = [];
  const end = argv.indexOf("--");
  const head = end === -1 ? argv : argv.slice(0, end);
  for (const arg of head) {
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 2 && !/^--(chromium|gecko)-binary=/.test(arg)) args.push(arg.slice(0, eq), arg.slice(eq + 1));
    else args.push(arg);
  }
  return { args, afterDoubleDash: end === -1 ? [] : argv.slice(end + 1) };
}

/** A whole number from `min` to `max`, or a usage error (exit 2) that names the flag. */
function wholeNumber(flag: string, raw: string, min: number, max: number): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) {
    console.error(`Invalid ${flag} "${raw}". Expected a whole number from ${min} to ${max}.`);
    process.exit(2);
  }
  return n;
}

export function parseFlags(command: string, argv: string[], allowUnknown = false) {
  const { args, afterDoubleDash } = normalizeFlagArgs(argv);
  let targetDir = process.cwd();
  const positionals: string[] = [];
  let browser: BrowserTarget | undefined;
  const browsersList: BrowserTarget[] = [];
  let manifestVersion: ManifestVersion | undefined;
  let open: boolean | string = false;
  let port: number | undefined;
  let chromiumBinary: string | undefined;
  let geckoBinary: string | undefined;
  let prevManifestPath: string | undefined;
  let baselinePath: string | undefined;
  let strict = false;
  let addonLint = false;
  let split = false;
  let app: string | undefined;
  let allApps = false;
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
  let buildNumber: string | undefined;
  let noUpload = false;
  let initCi = false;
  let ios = false;
  let projectLocation: string | undefined;
  let run = false;
  let logLevelFilter: string | undefined;
  let logFormatFlag: string | undefined;
  let logLimit: number | undefined;
  let timeoutSeconds: number | undefined;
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
  let keepOutputDir = false;
  let bunCheck: boolean | undefined;
  let wrapVitePlugins = false;
  let headed = false;
  let perfRuns: number | undefined;
  let tax = false;
  let staticOnly = false;
  let mcpCall: string | undefined;
  let mcpInput: string | undefined;
  let killSw = false;
  let why = false;
  const smokeUrls: string[] = [];
  let fakeApi = false;
  let previewStorage: string | undefined;
  let previewLocale: string | undefined;
  let previewMessages: string | undefined;
  let previewBackground = false;
  const hostMap: Record<string, string> = {};
  let smokeFlag: boolean | undefined;
  let testsFlag: boolean | undefined;
  let nativeHost = false;
  let fix = false;
  let shrink = false;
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
  const sourcePackages: string[] = [];

  const requireValue = (flag: string, idx: number): string => {
    const val = args[idx + 1];
    // A value may start with a dash when it is a number (`-1`, `-0.5`).
    if (!val || (val.startsWith("-") && !/^-\d/.test(val))) {
      console.error(`Missing value for ${flag}`);
      process.exit(2);
    }
    return val;
  };

  const validBrowsers = new Set<BrowserTarget>(["chrome", "firefox", "firefox-android", "safari", "edge", "opera", "ladybird"]);
  const validTemplates = new Set<InitTemplate>(["vanilla-ts", "react-ts", "vue-ts", "svelte-ts", "solid-ts", "webmcp", "workflow"]);
  const validTargets = new Set<PublishTarget>(["chrome", "firefox", "edge", "safari"]);
  const validChannels = new Set(["listed", "unlisted", "beta"]);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--browser" || arg === "-b") {
      // `-b chrome,firefox` names several browsers (used by `extkit dev`); the first is the main one.
      for (const val of requireValue(arg, i++).split(",").map((v) => v.trim()).filter(Boolean)) {
        if (!validBrowsers.has(val as BrowserTarget)) {
          console.error(`Invalid browser "${val}". Expected: ${[...validBrowsers].join(", ")}`);
          process.exit(2);
        }
        if (!browsersList.includes(val as BrowserTarget)) browsersList.push(val as BrowserTarget);
      }
      browser = browsersList[0];
    } else if (arg === "--chromium-binary" || arg.startsWith("--chromium-binary=")) {
      chromiumBinary = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : requireValue(arg, i++);
    } else if (arg === "--gecko-binary" || arg.startsWith("--gecko-binary=")) {
      geckoBinary = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : requireValue(arg, i++);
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
      if (next && !next.startsWith("-") && /^(popup|options|sidepanel|newtab|devtools|sandbox)$|^https?:\/\//i.test(next)) {
        open = next;
        i++;
      } else {
        open = true;
      }
    } else if (arg === "--port" || arg === "-p") {
      const raw = requireValue(arg, i++);
      const p = Number(raw);
      if (!Number.isInteger(p) || p <= 0 || p > 65535) {
        console.error(`Invalid port "${raw}". Expected a whole number from 1 to 65535.`);
        process.exit(2);
      }
      port = p;
    } else if (arg === "--prev") {
      prevManifestPath = resolve(requireValue(arg, i++));
    } else if (arg === "--baseline") {
      baselinePath = resolve(requireValue(arg, i++));
    } else if (arg === "--app") {
      app = requireValue(arg, i++);
    } else if (arg === "--all-apps") {
      allApps = true;
    } else if (arg === "--split") {
      split = true;
    } else if (arg === "--addon-lint") {
      addonLint = true;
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
    } else if (arg === "--project-location") {
      projectLocation = requireValue(arg, i++);
    } else if (arg === "--run") {
      run = true;
    } else if (arg === "--macos-only") {
      macOsOnly = true;
    } else if (arg === "--build-number") {
      buildNumber = requireValue(arg, i++);
    } else if (arg === "--init-ci" || (arg === "--ci" && command === "init")) {
      initCi = true;
    } else if (arg === "--no-upload") {
      noUpload = true;
    } else if (arg === "--ios") {
      ios = true;
    } else if (arg === "--level") {
      logLevelFilter = requireValue(arg, i++);
    } else if (arg === "--format") {
      logFormatFlag = requireValue(arg, i++);
    } else if (arg === "--limit") {
      logLimit = wholeNumber(arg, requireValue(arg, i++), 1, 100_000);
    } else if (arg === "--timeout") {
      timeoutSeconds = wholeNumber(arg, requireValue(arg, i++), 1, 86_400);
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
    } else if (arg === "--headed") {
      headed = true;
    } else if (arg === "--runs") {
      perfRuns = wholeNumber(arg, requireValue(arg, i++), 1, 100);

    } else if (arg === "--why") {
      why = true;
    } else if (arg === "--fake-api") {
      fakeApi = true;
    } else if (arg === "--storage") {
      previewStorage = resolve(requireValue(arg, i++));
    } else if (arg === "--background") {
      previewBackground = true;
    } else if (arg === "--messages") {
      previewMessages = resolve(requireValue(arg, i++));
    } else if (arg === "--locale") {
      previewLocale = requireValue(arg, i++);
    } else if (arg === "--url") {
      smokeUrls.push(requireValue(arg, i++));
    } else if (arg === "--host-map") {
      const val = requireValue(arg, i++);
      const eq = val.indexOf("=");
      if (eq < 1 || eq === val.length - 1) {
        console.error(`Invalid --host-map "${val}". Expected: host=address:port, for example app.example.com=127.0.0.1:4000`);
        process.exit(2);
      }
      hostMap[val.slice(0, eq)] = val.slice(eq + 1);
    } else if (arg === "--smoke" || arg === "--no-smoke") {
      smokeFlag = arg === "--smoke";
    } else if (arg === "--tests" || arg === "--no-tests") {
      testsFlag = arg === "--tests";
    } else if (arg === "--wrap-vite-plugins") {
      wrapVitePlugins = true;
    } else if (arg === "--bun-check" || arg === "--no-bun-check") {
      bunCheck = arg === "--bun-check";
    } else if (arg === "--keep-output-dir") {
      keepOutputDir = true;
    } else if (arg === "--native-host") {
      nativeHost = true;
    } else if (arg === "--fix") {
      fix = true;
    } else if (arg === "--shrink") {
      shrink = true;
    } else if (arg === "--profile") {
      profile = true;
    } else if (arg === "--tax") {
      tax = true;
    } else if (arg === "--static") {
      staticOnly = true;
    } else if (arg === "--call") {
      mcpCall = requireValue(arg, i++);
    } else if (arg === "--input") {
      mcpInput = requireValue(arg, i++);
    } else if (arg === "--kill-sw") {
      killSw = true;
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
    } else if (arg === "--source-package") {
      sourcePackages.push(requireValue(arg, i++));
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
        f === "bedframe" ||
        f === "webextension-toolbox" ||
        f === "chrome-extension-boilerplate" ||
        f === "parcel" ||
        f === "rollup-chrome-extension"
      ) {
        from = f;
      } else if (f === "extension.js" || f === "extensionjs") from = "extension";
      else if (f === "toolbox") from = "webextension-toolbox";
      else if (f === "boilerplate" || f === "ceb") from = "chrome-extension-boilerplate";
      else if (f === "rollup" || f === "rollup-plugin-chrome-extension") from = "rollup-chrome-extension";
      else {
        console.error(`Invalid --from "${f}". Expected: wxt, plasmo, extension, crxjs, vite-web-extension, bedframe, webextension-toolbox, chrome-extension-boilerplate, parcel, rollup-chrome-extension`);
        process.exit(2);
      }
    } else if (arg.startsWith("-") && !/^-\d/.test(arg)) {
      if (!allowUnknown) {
        console.error(`Unknown flag: ${arg}`);
        process.exit(2);
      }
    } else {
      positionals.push(arg);
      targetDir = resolve(arg);
    }
  }
  positionals.push(...afterDoubleDash);
  // These commands take one folder. A second one used to replace the first without a word (`build a b` built only b).
  if (!allowUnknown && SINGLE_FOLDER_COMMANDS.has(command) && positionals.length > 1) {
    console.error(`Too many arguments for "${command}": it takes one project folder, but got ${positionals.map((p) => `"${p}"`).join(", ")}.`);
    process.exit(2);
  }
  if (command in LEADING_ARGS || OPEN_ENDED_ARGS.has(command)) {
    const dir = projectDirFromPositionals(command, positionals);
    if (dir) positionals.pop(); // the folder is not one of the command's own arguments
    targetDir = dir ?? process.cwd();
  }
  return {
    targetDir,
    positionals,
    browser,
    browsersList,
    manifestVersion,
    open,
    port,
    chromiumBinary,
    geckoBinary,
    prevManifestPath,
    baselinePath,
    strict,
    addonLint,
    split,
    app,
    allApps,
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
    projectLocation,
    run,
    macOsOnly,
    buildNumber,
    noUpload,
    initCi,
    ios,
    logLevelFilter,
    logFormatFlag,
    logLimit,
    timeoutSeconds,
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
    keepOutputDir,
    bunCheck,
    wrapVitePlugins,
    headed,
    smokeUrls,
    fakeApi,
    previewStorage,
    previewLocale,
    previewMessages,
    previewBackground,
    perfRuns,
    tax,
    staticOnly,
    mcpCall,
    mcpInput,
    killSw,
    why,
    hostMap,
    smokeFlag,
    testsFlag,
    nativeHost,
    fix,
    shrink,
    profile,
    dropConsole,
    mv2ToMv3,
    vendorVersion,
    saveDefaults,
    filenameTemplate,
    copyIgnore,
    compileIgnore,
    sourcePackages,
    reviewerNotes,
    verify,
    affected,
    changedRaw,
  };
}
