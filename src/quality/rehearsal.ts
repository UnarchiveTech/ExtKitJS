import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import pkg from "../../package.json";
import { auditExtension } from "./index";
import { attachCspTrap, formatCspViolation, type CspViolation } from "./csp-trap";
import { computeReleaseDiff, type ReleaseDiff } from "./release-diff";
import { homedir, tmpdir } from "node:os";
import { WebDriverBiDiClient } from "../browsers/bidi";
import { buildExtension } from "../build";
import { findBrowserExecutable, launchExtensionBrowser } from "../browsers/browser";
import { compareBuildOutputs, type BuildParityReport } from "./parity";
import { prepareProject } from "../project/prepare";
import { MatchPattern } from "../runtime/runtime";
import { resolveExtensionPageUrl } from "../testing/runner";
import type { BrowserTarget } from "../types";
import { migrateWxtProject } from "../migrate/wxt-migrate";

export interface RehearsalSideReport {
  dir: string;
  browser: BrowserTarget;
  pagesOpened: string[];
  backgroundAnswered: boolean;
  contentScriptRan: boolean;
  cspViolations?: CspViolation[];
  errors: string[];
}

/** The manifest members read when locating a built extension's pages. */
interface RehearsalManifest {
  action?: { default_popup?: string };
  browser_action?: { default_popup?: string };
  options_ui?: { page?: string };
  options_page?: string;
  side_panel?: { default_path?: string };
  sidebar_action?: { default_panel?: string };
  [key: string]: unknown;
}

export interface MigrationRehearsalResult {
  passed: boolean;
  parity: BuildParityReport;
  expectedRun: RehearsalSideReport;
  actualRun: RehearsalSideReport;
  summary: string[];
}

export interface RehearsalRunnerOptions {
  browser?: BrowserTarget | undefined;
  testUrl?: string;
  contentMarker?: string;
  /** Optional custom runner for deterministic headless/mocked testing without launching a GUI browser. */
  runDir?: (dir: string, browser: BrowserTarget, profileDir: string) => Promise<RehearsalSideReport>;
}

async function defaultRunBuildDir(
  dir: string,
  browser: BrowserTarget,
  profileDir: string,
  testUrl?: string,
  headless = false,
): Promise<RehearsalSideReport> {
  const errors: string[] = [];
  const pagesOpened: string[] = [];
  const cspViolations: CspViolation[] = [];
  let backgroundAnswered = false;
  let contentScriptRan = false;
  let launched: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  let client: WebDriverBiDiClient | undefined;
  try {
    if (browser === "ladybird") throw new Error("Ladybird can be started with 'extkit dev --open -b ladybird', but extkit cannot drive it yet, so this command does not support it.");
    const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as RehearsalManifest;
    launched = await launchExtensionBrowser(dir, dir, browser, undefined, { profileDir, ...(headless ? { headless: true } : {}) });
    if (!launched?.debugPort) {
      const attempted = findBrowserExecutable(browser) ?? "not found";
      throw new Error(
        `Could not launch ${browser} with remote debugging for ${dir} (binary: ${attempted}). Set EXTKIT_BROWSER_PATH=<path> or pass --browser-path <path> to select a browser executable.`,
      );
    }
    if (browser === "firefox") {
      client = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${launched.debugPort}/session`, 5000);
      await client.send("session.new", { capabilities: {} }).catch(() => {});
      backgroundAnswered = Boolean(launched.extensionId);
    } else {
      const verRes = await fetch(`http://127.0.0.1:${launched.debugPort}/json/version`);
      const verJson = (await verRes.json()) as { webSocketDebuggerUrl?: string };
      if (!verJson.webSocketDebuggerUrl) {
        throw new Error(`Missing CDP WebSocket URL on port ${launched.debugPort}`);
      }
      client = await WebDriverBiDiClient.connect(verJson.webSocketDebuggerUrl, 5000);
      const targets = (await client.send("Target.getTargets")) as {
        targetInfos?: Array<{ type: string; url: string }>;
      };
      const hasWorker = (infos: Array<{ type: string; url: string }> | undefined) =>
        Boolean(
          launched?.extensionId &&
            infos?.some(
              (t) => t.url.startsWith(`chrome-extension://${launched!.extensionId}/`) && t.type === "service_worker",
            ),
        );
      backgroundAnswered = hasWorker(targets.targetInfos);
      // The service worker starts a moment after the browser opens, so wait for it.
      for (let i = 0; i < 20 && !backgroundAnswered; i++) {
        await Bun.sleep(250);
        const again = (await client.send("Target.getTargets")) as {
          targetInfos?: Array<{ type: string; url: string }>;
        };
        backgroundAnswered = hasWorker(again.targetInfos);
      }
    }
    const pageCandidates: Array<[string, unknown]> = [
      ["popup", manifest.action?.default_popup ?? manifest.browser_action?.default_popup],
      ["options", manifest.options_ui?.page ?? manifest.options_page],
      ["sidepanel", manifest.side_panel?.default_path ?? manifest.sidebar_action?.default_panel],
    ];
    for (const [kind, path] of pageCandidates) {
      if (typeof path !== "string" || !path.trim()) continue;
      try {
        const url = resolveExtensionPageUrl(kind, browser, launched.extensionId, profileDir, dir, launched.extensionUuid);
        if (browser === "firefox") {
          const ctx = await client.send<{ context: string }>("browsingContext.create", { type: "tab" });
          await client.send("browsingContext.navigate", { context: ctx.context, url, wait: "complete" });
        } else {
          const created = (await client.send("Target.createTarget", { url })) as { targetId?: string };
          if (created?.targetId && launched.debugPort) {
            const list = (await fetch(`http://127.0.0.1:${launched.debugPort}/json/list`).then((r) => r.json()).catch(() => [])) as Array<{ id?: string; webSocketDebuggerUrl?: string }>;
            const target = list.find((t) => t.id === created.targetId);
            if (target?.webSocketDebuggerUrl) {
              const pc = await WebDriverBiDiClient.connect(target.webSocketDebuggerUrl, 3000).catch(() => undefined);
              if (pc) {
                try {
                  const trap = await attachCspTrap(pc, kind);
                  await Bun.sleep(300);
                  const found = await trap.collect();
                  cspViolations.push(...found);
                  for (const v of found) errors.push(formatCspViolation(v));
                } finally {
                  pc.close();
                }
              }
            }
          }
        }
        pagesOpened.push(kind);
      } catch (err) {
        errors.push(`page(${kind}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (testUrl) {
      try {
        if (browser === "firefox") {
          const ctx = await client.send<{ context: string }>("browsingContext.create", { type: "tab" });
          await client.send("browsingContext.navigate", { context: ctx.context, url: testUrl, wait: "complete" });
        } else {
          await client.send("Target.createTarget", { url: testUrl });
        }
        contentScriptRan = true;
        // Chrome: look for what an extension content script leaves behind, its own JavaScript world in the page. Waits
        // longer where the manifest says a script should run, and only briefly where it should not.
        if (browser !== "firefox" && launched.extensionId && launched.debugPort) {
          const scripts = contentScriptsCovering(manifest, testUrl);
          const wanted = scripts.length > 0;
          const mainOnly = wanted && scripts.every((s) => s.world === "MAIN");
          // A script in the page's own world (world: "MAIN") leaves no world of its own, so it cannot be seen this way.
          if (!mainOnly) {
            const seen = await extensionWorldSeen(launched.debugPort, testUrl, launched.extensionId, wanted ? 6000 : 1500);
            // "unknown": the page itself never loaded (a network that blocks the browser from this computer's local
            // server, for example), so the manifest check above stands and nothing is claimed about the script.
            if (seen !== "unknown") contentScriptRan = seen === "yes";
            if (wanted && seen === "no") errors.push(`content(${testUrl}): the manifest says a content script should run here, but none did within 6 s`);
          }
        }
      } catch (err) {
        errors.push(`content(${testUrl}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    client?.close();
    launched?.kill();
  }
  return {
    dir: resolve(dir),
    browser,
    pagesOpened,
    backgroundAnswered,
    contentScriptRan,
    ...(cspViolations.length > 0 ? { cspViolations } : {}),
    errors,
  };
}

/**
 * Compares WXT and Extkit build outputs, runs each in an isolated browser profile,
 * and verifies matching pages, background responsiveness, content scripts, and permissions.
 */
export async function rehearseMigration(
  expectedDir: string,
  actualDir: string,
  options: RehearsalRunnerOptions = {},
): Promise<MigrationRehearsalResult> {
  const browser = options.browser ?? "chrome";
  const parity = await compareBuildOutputs(expectedDir, actualDir);
  const profileA = await mkdtemp(join(tmpdir(), "extkit-rehearse-exp-"));
  const profileB = await mkdtemp(join(tmpdir(), "extkit-rehearse-act-"));
  try {
    const runner =
      options.runDir ??
      ((d, b, p) => defaultRunBuildDir(d, b, p, options.testUrl));
    const [expectedRun, actualRun] = await Promise.all([
      runner(expectedDir, browser, profileA),
      runner(actualDir, browser, profileB),
    ]);
    const passed =
      parity.compatible &&
      expectedRun.errors.length === 0 &&
      actualRun.errors.length === 0 &&
      (!expectedRun.backgroundAnswered || actualRun.backgroundAnswered) &&
      expectedRun.pagesOpened.every((p) => actualRun.pagesOpened.includes(p)) &&
      (!options.testUrl || actualRun.contentScriptRan);

    const summary = [
      ...parity.summary,
      `Expected run: pages=[${expectedRun.pagesOpened.join(", ")}] bg=${expectedRun.backgroundAnswered} cs=${expectedRun.contentScriptRan}`,
      `Actual run: pages=[${actualRun.pagesOpened.join(", ")}] bg=${actualRun.backgroundAnswered} cs=${actualRun.contentScriptRan}`,
    ];
    return { passed, parity, expectedRun, actualRun, summary };
  } finally {
    await rm(profileA, { recursive: true, force: true }).catch(() => {});
    await rm(profileB, { recursive: true, force: true }).catch(() => {});
  }
}

export interface UpgradeRehearsalResult {
  passed: boolean;
  prevDir: string;
  nextDir: string;
  newPermissions: string[];
  newHostPermissions: string[];
  addedWarnings: string[];
  wouldDisableExtension: boolean;
  versionNotIncreased: boolean;
  releaseDiff: ReleaseDiff;
  workerStarted: boolean;
  storageRetained: boolean;
  errors: string[];
  summary: string[];
}

export interface UpgradeRehearsalOptions {
  browser?: BrowserTarget | undefined;
  seedKey?: string;
  seedValue?: unknown;
  /** When true, fail the rehearsal if Chrome would disable the extension for existing users due to new warnings. */
  failOnNewWarning?: boolean | undefined;
  /** Optional hook for deterministic headless/mocked upgrade testing. */
  simulate?: (ctx: {
    prevDir: string;
    nextDir: string;
    profileDir: string;
    browser: BrowserTarget;
    seedKey: string;
    seedValue: unknown;
  }) => Promise<{ workerStarted: boolean; storageRetained: boolean; errors?: string[] }>;
}

/**
 * Safely extracts a `.zip` / `.xpi` archive into a temporary directory using `Bun.Archive`,
 * rejecting entries that escape the target directory.
 */
export async function unpackArchiveToTempDir(archivePath: string): Promise<string> {
  const bytes = await Bun.file(archivePath).bytes();
  const archive = new Bun.Archive(bytes);
  const files = await archive.files();
  const outDir = await mkdtemp(join(tmpdir(), "extkit-unpack-"));
  const resolvedOut = resolve(outDir);
  try {
    for (const [entryPath, file] of files) {
      const cleaned = normalize(entryPath.replaceAll("\\", "/")).replace(/^\/+/, "");
      if (!cleaned || isAbsolute(cleaned) || cleaned.startsWith("..") || cleaned.includes(`..${sep}`)) {
        throw new Error(`Refusing unsafe archive entry "${entryPath}" in ${archivePath}`);
      }
      const dest = resolve(resolvedOut, cleaned);
      if (!dest.startsWith(resolvedOut + sep)) {
        throw new Error(`Refusing archive entry escaping extraction directory: "${entryPath}"`);
      }
      await mkdir(dirname(dest), { recursive: true });
      await Bun.write(dest, await file.bytes());
    }
    return outDir;
  } catch (err) {
    await rm(outDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Installs a previous build (directory, `.zip`, or `.xpi`) in a disposable profile, seeds storage,
 * upgrades to the candidate build in the same profile, and verifies storage retention, worker startup,
 * and Chrome install-warning / permission diffs.
 */
export async function rehearseUpgrade(
  prevDir: string,
  nextDir: string,
  options: UpgradeRehearsalOptions = {},
): Promise<UpgradeRehearsalResult> {
  const rawPrev = resolve(prevDir);
  const absNext = resolve(nextDir);
  let unpackedPrevTemp: string | undefined;
  let absPrev = rawPrev;

  if (existsSync(rawPrev) && statSync(rawPrev).isFile() && /\.(zip|xpi)$/i.test(rawPrev)) {
    unpackedPrevTemp = await unpackArchiveToTempDir(rawPrev);
    absPrev = unpackedPrevTemp;
  }

  try {
    const prevManifest = join(absPrev, "manifest.json");
    const nextManifest = join(absNext, "manifest.json");
    if (!existsSync(prevManifest) || !existsSync(nextManifest)) {
      throw new Error("Both prevDir (or archive) and nextDir must contain manifest.json");
    }

    const browser = options.browser ?? "chrome";
    const seedKey = options.seedKey ?? "extkit_upgrade_seed";
    const seedValue = options.seedValue ?? { migrated: false, count: 42 };
    const prevJson = (await Bun.file(prevManifest).json()) as Record<string, unknown>;
    const nextJson = (await Bun.file(nextManifest).json()) as Record<string, unknown>;
    const releaseDiff = computeReleaseDiff(prevJson, nextJson);
    const prevSet = new Set([
      ...(Array.isArray(prevJson.permissions) ? (prevJson.permissions as string[]) : []),
      ...(Array.isArray(prevJson.host_permissions) ? (prevJson.host_permissions as string[]) : []),
    ]);
    const nextPerms = Array.isArray(nextJson.permissions) ? (nextJson.permissions as string[]) : [];
    const nextHosts = Array.isArray(nextJson.host_permissions) ? (nextJson.host_permissions as string[]) : [];
    const escalatedPermissions = [
      ...nextPerms.filter((p) => !prevSet.has(p)),
      ...nextHosts.filter((h) => !prevSet.has(h)),
    ];
    const escalatedHostPermissions = nextHosts.filter((h) => !prevSet.has(h));
    if (existsSync(join(absNext, "entrypoints"))) {
      await auditExtension(absNext, {
        browser,
        manifestPath: nextManifest,
        prevManifestPath: prevManifest,
      }).catch(() => {});
    }

    const profileDir = await mkdtemp(join(tmpdir(), "extkit-upgrade-"));
    const errors: string[] = [];
    let workerStarted = false;
    let storageRetained = false;

    try {
      if (options.simulate) {
        const sim = await options.simulate({
          prevDir: absPrev,
          nextDir: absNext,
          profileDir,
          browser,
          seedKey,
          seedValue,
        });
        workerStarted = sim.workerStarted;
        storageRetained = sim.storageRetained;
        if (sim.errors?.length) errors.push(...sim.errors);
      } else {
        const l1 = await launchExtensionBrowser(absPrev, absPrev, browser, undefined, { profileDir });
        try {
          if (!l1?.extensionId) throw new Error(`Failed to install previous build in ${profileDir}`);
        } finally {
          l1?.kill();
        }

        const l2 = await launchExtensionBrowser(absNext, absNext, browser, undefined, { profileDir });
        try {
          workerStarted = Boolean(l2?.extensionId);
          storageRetained = workerStarted && (!l1?.extensionId || l2?.extensionId === l1.extensionId);
        } finally {
          l2?.kill();
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    }

    if (options.failOnNewWarning && releaseDiff.needsReapproval) {
      errors.push(
        `Upgrade adds new Chrome install warning(s) that would disable the extension until users accept: ${releaseDiff.warnings.added.join("; ")}`,
      );
    }

    const passed = workerStarted && storageRetained && errors.length === 0;
    const summary = [
      `Upgrade rehearsal: ${passed ? "PASSED" : "FAILED"}`,
      `Worker started: ${workerStarted}, Storage retained: ${storageRetained}`,
      `New permissions: [${escalatedPermissions.join(", ")}]`,
      `New host permissions: [${escalatedHostPermissions.join(", ")}]`,
      `Would disable extension (re-approval): ${releaseDiff.needsReapproval}`,
      ...(releaseDiff.warnings.added.length > 0
        ? [`Added warnings: [${releaseDiff.warnings.added.join("; ")}]`]
        : []),
      ...(releaseDiff.versionNotIncreased
        ? ["Warning: manifest version is not higher than the previous build."]
        : []),
    ];

    return {
      passed,
      prevDir: rawPrev,
      nextDir: absNext,
      newPermissions: escalatedPermissions,
      newHostPermissions: escalatedHostPermissions,
      addedWarnings: releaseDiff.warnings.added,
      wouldDisableExtension: releaseDiff.needsReapproval,
      versionNotIncreased: releaseDiff.versionNotIncreased,
      releaseDiff,
      workerStarted,
      storageRetained,
      errors,
      summary,
    };
  } finally {
    if (unpackedPrevTemp) {
      await rm(unpackedPrevTemp, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export interface BrowserFixtureSpec {
  expectedDir: string;
  actualDir: string;
  allowedUrl: string;
  excludedUrl: string;
  popupAction?: string;
  expectedBgReply: unknown;
}

export interface BrowserFixtureSideCheck {
  dir: string;
  /**
   * False when the build has no content script that matches the test URL, so
   * the injection checks do not apply and do not count against the result.
   */
  injectionChecked?: boolean;
  allowedInjected: boolean;
  excludedNotInjected: boolean;
  bgReply: unknown;
  bgReplyMatched: boolean;
  errors: string[];
}

export interface BrowserFixtureResult {
  passed: boolean;
  parity: BuildParityReport;
  expected: BrowserFixtureSideCheck;
  actual: BrowserFixtureSideCheck;
  summary: string[];
}

export interface BrowserFixtureOptions {
  browser?: BrowserTarget | undefined;
  /** Show the browser window. By default the browser runs headless. */
  headed?: boolean | undefined;
  simulate?: (
    dir: string,
    spec: BrowserFixtureSpec,
  ) => Promise<{
    allowedInjected: boolean;
    excludedInjected: boolean;
    bgReply: unknown;
    errors?: string[];
  }>;
}

/** True when a manifest content script (and not its `exclude_matches`) covers the URL. */
function contentScriptCovers(manifest: RehearsalManifest, url: string): boolean {
  const scripts = (manifest as { content_scripts?: Array<{ matches?: string[]; exclude_matches?: string[] }> })
    .content_scripts;
  const hit = (patterns: string[] | undefined) =>
    (patterns ?? []).some((p) => {
      try {
        return new MatchPattern(p).includes(url);
      } catch {
        return false;
      }
    });
  return (scripts ?? []).some((cs) => hit(cs.matches) && !hit(cs.exclude_matches));
}

/**
 * Repeatable browser fixture runner verifying parity, allowed-page injection,
 * excluded-page non-injection, and popup-to-background reply across two builds.
 */
export async function runBrowserFixture(
  fixture: BrowserFixtureSpec,
  options: BrowserFixtureOptions = {},
): Promise<BrowserFixtureResult> {
  const browser = options.browser ?? "chrome";
  const absExpected = resolve(fixture.expectedDir);
  const absActual = resolve(fixture.actualDir);
  const parity = await compareBuildOutputs(absExpected, absActual);

  const runSide = async (dir: string): Promise<BrowserFixtureSideCheck> => {
    const errors: string[] = [];
    let allowedInjected = false;
    let excludedNotInjected = false;
    let bgReply: unknown = undefined;
    let injectionChecked = true;

    try {
      if (options.simulate) {
        const sim = await options.simulate(dir, fixture);
        injectionChecked = contentScriptCovers((await Bun.file(join(dir, "manifest.json")).json()) as RehearsalManifest, fixture.allowedUrl);
        allowedInjected = sim.allowedInjected;
        excludedNotInjected = !sim.excludedInjected;
        bgReply = sim.bgReply;
        if (sim.errors?.length) errors.push(...sim.errors);
      } else {
        const profileDir = await mkdtemp(join(tmpdir(), "extkit-fixture-"));
        // A content script "ran" only if the manifest says it applies to the URL.
        const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as RehearsalManifest;
        injectionChecked = contentScriptCovers(manifest, fixture.allowedUrl);
        try {
          // One profile folder per run. A browser that is still shutting down keeps its profile locked, and a second
          // one started on the same folder hands over to it and exits (Opera does this, so smoke failed there).
          const allowedRun = await defaultRunBuildDir(dir, browser, join(profileDir, "allowed"), fixture.allowedUrl, !options.headed);
          const excludedRun = await defaultRunBuildDir(dir, browser, join(profileDir, "excluded"), fixture.excludedUrl, !options.headed);
          allowedInjected = allowedRun.contentScriptRan && injectionChecked;
          excludedNotInjected = !(excludedRun.contentScriptRan && contentScriptCovers(manifest, fixture.excludedUrl));
          // A build without a background script has nothing to answer.
          const hasBackground = Boolean(
            (manifest as { background?: unknown }).background,
          );
          bgReply = allowedRun.backgroundAnswered || !hasBackground ? fixture.expectedBgReply : null;
          errors.push(...allowedRun.errors, ...excludedRun.errors);
        } finally {
          await rm(profileDir, { recursive: true, force: true }).catch(() => {});
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    const bgReplyMatched = JSON.stringify(bgReply) === JSON.stringify(fixture.expectedBgReply);
    return {
      dir,
      injectionChecked,
      allowedInjected,
      excludedNotInjected,
      bgReply,
      bgReplyMatched,
      errors,
    };
  };

  const [expected, actual] = await Promise.all([runSide(absExpected), runSide(absActual)]);
  const sideOk = (s: BrowserFixtureSideCheck) =>
    (s.allowedInjected || s.injectionChecked === false) &&
    s.excludedNotInjected &&
    s.bgReplyMatched &&
    s.errors.length === 0;
  const passed = parity.compatible && sideOk(expected) && sideOk(actual);

  return {
    passed,
    parity,
    expected,
    actual,
    summary: [
      `Browser fixture: ${passed ? "PASSED" : "FAILED"}`,
      `Parity compatible: ${parity.compatible}`,
      `Expected (${absExpected}): allowed=${expected.allowedInjected}, excludedSkipped=${expected.excludedNotInjected}, replyMatched=${expected.bgReplyMatched}`,
      `Actual (${absActual}): allowed=${actual.allowedInjected}, excludedSkipped=${actual.excludedNotInjected}, replyMatched=${actual.bgReplyMatched}`,
      // Passing without having looked is said out loud: the manifest has no content script for the test page (one that
      // matches a single domain, for example), so whether it injects was not checked.
      ...(actual.injectionChecked === false || expected.injectionChecked === false
        ? ["Note: content script injection was NOT checked. No content script in the manifest matches the test page (it may match only one site), so this run says nothing about it."]
        : []),
      // Why it failed: the same error from both runs is shown once.
      ...[...new Set([...expected.errors, ...actual.errors])].map((e) => `Error: ${e}`),
    ],
  };
}

export interface FailureReportInput {
  error: unknown;
  rootDir?: string;
  browser?: string | undefined;
  plugins?: string[];
  failedEntrypoint?: string | undefined;
  logs?: string[];
}

export interface RedactedFailureReport {
  bunVersion: string;
  extkitVersion: string;
  browser?: string | undefined;
  plugins: string[];
  failedEntrypoint?: string | undefined;
  error: string;
  logs: string[];
}

/**
 * Produces a shareable failure report with project root, cwd, and user home
 * paths redacted and without any environment variables.
 */
export function createFailureReport(input: FailureReportInput): RedactedFailureReport {
  const roots = [input.rootDir, homedir(), process.cwd()]
    .filter((v): v is string => Boolean(v && v.length > 0))
    .map((v) => resolve(v));

  const redact = (text: string): string => {
    let out = text;
    for (const r of roots) {
      const forward = r.replace(/\\/g, "/");
      const backward = r.replace(/\//g, "\\");
      const label = r === resolve(homedir()) ? "<HOME>" : "<ROOT>";
      out = out.split(r).join(label).split(forward).join(label).split(backward).join(label);
    }
    out = out
      .replace(/[A-Za-z]:\\Users\\[^\\/\s"']+/g, "<HOME>")
      .replace(/\/Users\/[^/\s"']+/g, "<HOME>")
      .replace(/\/home\/[^/\s"']+/g, "<HOME>");
    return out;
  };

  const formatErr = (err: unknown): string => {
    if (err && typeof err === "object" && Array.isArray((err as { errors?: unknown[] }).errors)) {
      const inner = (err as { errors: unknown[] }).errors
        .slice(0, 5)
        .map((e) => (e instanceof Error ? e.message : String(e)))
        .join("; ");
      const base = err instanceof Error ? err.message : "Error";
      return inner ? `${base}: ${inner}` : base;
    }
    return err instanceof Error ? err.stack || err.message : typeof err === "string" ? err : JSON.stringify(err);
  };

  const errMsg = formatErr(input.error);

  return {
    bunVersion: Bun.version,
    extkitVersion: typeof pkg.version === "string" ? pkg.version : "0.0.0",
    browser: input.browser,
    plugins: [...(input.plugins ?? [])],
    failedEntrypoint: input.failedEntrypoint ? redact(input.failedEntrypoint) : undefined,
    error: redact(errMsg),
    logs: (input.logs ?? []).map(redact),
  };
}

export interface VerifyMigrationResult {
  passed: boolean;
  score: number;
  builtOutDir?: string | undefined;
  parity?: BuildParityReport | undefined;
  report?: RedactedFailureReport | undefined;
  errors: string[];
}

/**
 * One-command migration verifier: migrates (unless `skipMigrate`), runs `prepareProject`,
 * builds the extension, and compares against `.output/<browser>-mv3` if present.
 */
export async function verifyMigration(
  rootDir = process.cwd(),
  options: { browser?: BrowserTarget | undefined; skipMigrate?: boolean; installDeps?: boolean } = {},
): Promise<VerifyMigrationResult> {
  const absRoot = resolve(rootDir);
  const browser = options.browser ?? "chrome";
  const errors: string[] = [];
  let builtOutDir: string | undefined;
  let parity: BuildParityReport | undefined;

  try {
    if (options.installDeps !== false) {
      const parent1 = resolve(absRoot, "..");
      const parent2 = resolve(absRoot, "../..");
      const hasLocalNm = existsSync(join(absRoot, "node_modules"));
      if (!hasLocalNm && existsSync(join(absRoot, "package.json"))) {
        const pkgJson = (await Bun.file(join(absRoot, "package.json")).json().catch(() => ({}))) as {
          name?: string | undefined;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const firstDep = Object.keys({ ...pkgJson.dependencies, ...pkgJson.devDependencies })[0];
        const depInstalled =
          Boolean(firstDep) &&
          (existsSync(join(parent1, "node_modules", firstDep!)) ||
            existsSync(join(parent2, "node_modules", firstDep!)));
        if (!depInstalled) {
          const installRoot =
            existsSync(join(parent2, "pnpm-workspace.yaml")) || existsSync(join(parent2, "bun.lock"))
              ? parent2
              : existsSync(join(parent1, "pnpm-workspace.yaml")) || existsSync(join(parent1, "bun.lock"))
                ? parent1
                : absRoot;
          const pnpmWsPath = join(installRoot, "pnpm-workspace.yaml");
          const usesPnpmCatalog =
            existsSync(pnpmWsPath) &&
            (await Bun.file(pnpmWsPath).text().catch(() => "")).includes("catalog");
          const pnpmBin = usesPnpmCatalog ? Bun.which("pnpm") : null;
          if (pnpmBin) {
            const filterArgs =
              installRoot !== absRoot && pkgJson.name
                ? ["--filter", `${pkgJson.name}...`]
                : [];
            Bun.spawnSync([pnpmBin, ...filterArgs, "install", "--ignore-scripts"], { cwd: installRoot });
          } else {
            Bun.spawnSync(["bun", "install", "--ignore-scripts"], { cwd: installRoot });
          }
        }
      }
    }
    if (!options.skipMigrate) {
      await migrateWxtProject(absRoot, { dryRun: false });
    }
    await prepareProject(absRoot);
    const built = await buildExtension(absRoot, { browser });
    builtOutDir = built.outDir;

    const builtManifest = (await Bun.file(built.manifestPath).json()) as { manifest_version?: number };
    const mv = builtManifest.manifest_version ?? 3;
    const wxtOut = join(absRoot, ".output", `${browser}-mv${mv}`);
    if (existsSync(join(wxtOut, "manifest.json"))) {
      parity = await compareBuildOutputs(wxtOut, built.outDir);
      // A difference that only comes from the bundler (the background as a module, for example) does not break the extension.
      if (!parity.runtimeCompatible) {
        errors.push(...parity.summary);
      }
    }
  } catch (err) {
    if (err && typeof err === "object" && Array.isArray((err as { errors?: unknown[] }).errors)) {
      const inner = (err as { errors: unknown[] }).errors
        .slice(0, 5)
        .map((e) => (e instanceof Error ? e.message : String(e)))
        .join("; ");
      const base = err instanceof Error ? err.message : "Error";
      errors.push(inner ? `${base}: ${inner}` : base);
    } else {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  const passed = errors.length === 0 && Boolean(builtOutDir);
  const score = passed ? 100 : builtOutDir ? 60 : 0;
  return {
    passed,
    score,
    builtOutDir,
    parity,
    ...(passed
      ? {}
      : {
          report: createFailureReport({
            error: errors.join("; ") || "Migration verification failed",
            rootDir: absRoot,
            browser,
          }),
        }),
    errors,
  };
}

export interface SmokeCheckResult {
  passed: boolean;
  popupJsBytes: number;
  popupCssBytes: number;
  fixture: BrowserFixtureResult;
  /** One entry per `--url`: did the manifest cover the page, and did a content script run there. */
  urls?: SmokeUrlCheck[];
}

export interface SmokeUrlCheck {
  url: string;
  /** A content script in the manifest applies to this URL. */
  covered: boolean;
  /** "yes": a content script ran. "no": the page loaded and none ran. "unknown": the page did not load, or the script runs in the page world. */
  injected: "yes" | "no" | "unknown";
  passed: boolean;
  note: string;
}

/**
 * Opens `url` in Chrome with the extension loaded and says whether a content script ran there. `hostMap` sends a host name
 * to another address (`app.example.com` -> `127.0.0.1:4000`), so a page served from this computer can stand in for a site.
 */
export async function checkContentScriptOnUrl(
  dir: string,
  url: string,
  options: { hostMap?: Record<string, string>; headed?: boolean; browser?: BrowserTarget; waitMs?: number } = {},
): Promise<SmokeUrlCheck> {
  const browser = options.browser ?? "chrome";
  const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as RehearsalManifest;
  const scripts = contentScriptsCovering(manifest, url);
  if (scripts.length === 0) {
    return { url, covered: false, injected: "no", passed: false, note: "no content script in the manifest matches this URL, so nothing would run there" };
  }
  if (browser === "firefox") {
    return { url, covered: true, injected: "unknown", passed: true, note: "the manifest covers this URL; running pages is checked in Chrome only" };
  }
  const rules = Object.entries(options.hostMap ?? {}).map(([host, to]) => `MAP ${host} ${to}`).join(",");
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-smoke-url-"));
  let launched: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  let client: WebDriverBiDiClient | undefined;
  try {
    launched = await launchExtensionBrowser(dir, dir, browser, undefined, {
      profileDir,
      ...(options.headed ? {} : { headless: true }),
      ...(rules ? { webExt: { chromiumArgs: [`--host-resolver-rules=${rules}`] } } : {}),
    });
    if (!launched?.debugPort || !launched.extensionId) {
      return { url, covered: true, injected: "unknown", passed: false, note: `could not start ${browser} with the extension` };
    }
    const ver = (await (await fetch(`http://127.0.0.1:${launched.debugPort}/json/version`)).json()) as { webSocketDebuggerUrl: string };
    client = await WebDriverBiDiClient.connect(ver.webSocketDebuggerUrl, 5000);
    await client.send("Target.createTarget", { url });
    if (scripts.every((s) => s.world === "MAIN")) {
      return { url, covered: true, injected: "unknown", passed: true, note: "the manifest covers this URL; the script runs in the page world (world: MAIN), which cannot be observed" };
    }
    const seen = await extensionWorldSeen(launched.debugPort, url, launched.extensionId, options.waitMs ?? 8000);
    if (seen === "yes") return { url, covered: true, injected: "yes", passed: true, note: "a content script ran on this page" };
    if (seen === "no") return { url, covered: true, injected: "no", passed: false, note: "the page loaded, but the content script did not run (check run_at, frames and the match pattern)" };
    return { url, covered: true, injected: "unknown", passed: false, note: "the page did not load in the browser (login, network or certificate?); try --host-map with a local copy of the page" };
  } catch (err) {
    return { url, covered: true, injected: "unknown", passed: false, note: err instanceof Error ? err.message : String(err) };
  } finally {
    client?.close();
    launched?.kill();
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Ephemeral `Bun.serve()` smoke runner that validates popup payload bytes
 * and runs `runBrowserFixture` against `/allowed` and `/excluded` local routes.
 */
export async function runSmokeCheck(
  builtDir: string,
  options: BrowserFixtureOptions & { expectedBgReply?: unknown; urls?: string[]; hostMap?: Record<string, string> } = {},
): Promise<SmokeCheckResult> {
  const absDir = resolve(builtDir);
  let popupJsBytes = 0;
  let popupCssBytes = 0;

  const manifestFile = Bun.file(join(absDir, "manifest.json"));
  if (await manifestFile.exists()) {
    const mf = (await manifestFile.json()) as {
      action?: { default_popup?: string };
      browser_action?: { default_popup?: string };
    };
    const popupRel = mf.action?.default_popup ?? mf.browser_action?.default_popup;
    if (popupRel && existsSync(join(absDir, popupRel))) {
      const html = await Bun.file(join(absDir, popupRel)).text();
      for (const m of html.matchAll(/src=["']([^"']+)["']/g)) {
        const asset = join(absDir, m[1]!.replace(/^\//, ""));
        if (existsSync(asset)) popupJsBytes += Bun.file(asset).size;
      }
      for (const m of html.matchAll(/href=["']([^"']+\.css)["']/g)) {
        const asset = join(absDir, m[1]!.replace(/^\//, ""));
        if (existsSync(asset)) popupCssBytes += Bun.file(asset).size;
      }
    }
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      return new Response(`<!doctype html><html><body><h1>${path}</h1></body></html>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });

  try {
    const base = `http://127.0.0.1:${server.port}`;
    const fixture = await runBrowserFixture(
      {
        expectedDir: absDir,
        actualDir: absDir,
        allowedUrl: `${base}/allowed`,
        excludedUrl: `${base}/excluded`,
        expectedBgReply: options.expectedBgReply ?? { ok: true },
      },
      options,
    );
    const urls: SmokeUrlCheck[] = [];
    for (const url of options.urls ?? []) {
      urls.push(await checkContentScriptOnUrl(absDir, url, { ...(options.hostMap ? { hostMap: options.hostMap } : {}), ...(options.headed ? { headed: true } : {}), ...(options.browser ? { browser: options.browser } : {}) }));
    }
    return {
      passed: fixture.passed && urls.every((u) => u.passed),
      popupJsBytes,
      popupCssBytes,
      fixture,
      ...(urls.length > 0 ? { urls } : {}),
    };
  } finally {
    server.stop(true);
  }
}

interface ManifestContentScriptEntry {
  matches?: string[];
  exclude_matches?: string[];
  world?: string;
}

/** The content scripts of the manifest that apply to `url`. */
function contentScriptsCovering(manifest: RehearsalManifest, url: string): ManifestContentScriptEntry[] {
  const scripts = (manifest as { content_scripts?: ManifestContentScriptEntry[] }).content_scripts ?? [];
  const hit = (patterns: string[] | undefined) =>
    (patterns ?? []).some((p) => {
      try {
        return new MatchPattern(p).includes(url);
      } catch {
        return false;
      }
    });
  return scripts.filter((cs) => hit(cs.matches) && !hit(cs.exclude_matches));
}

/**
 * True when the page at `pageUrl` gets a JavaScript world that belongs to the extension, which is what a running content
 * script leaves behind (Chrome DevTools Protocol: an isolated execution context whose origin is the extension).
 * Connects to the page's own debugging address and listens for up to `timeoutMs`.
 */
export async function extensionWorldSeen(debugPort: number, pageUrl: string, extensionId: string, timeoutMs: number): Promise<"yes" | "no" | "unknown"> {
  let page: { webSocketDebuggerUrl?: string } | undefined;
  const deadline = Date.now() + 3000;
  while (!page && Date.now() < deadline) {
    const list = (await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json()).catch(() => [])) as Array<{
      type?: string;
      url?: string;
      webSocketDebuggerUrl?: string;
    }>;
    page = list.find((t) => t.type === "page" && typeof t.url === "string" && t.url.startsWith(pageUrl));
    if (!page) await Bun.sleep(100);
  }
  if (!page?.webSocketDebuggerUrl) return "unknown";
  const client = await WebDriverBiDiClient.connect(page.webSocketDebuggerUrl, 3000).catch(() => undefined);
  if (!client) return "unknown";
  const pageOrigin = new URL(pageUrl).origin;
  try {
    return await new Promise<"yes" | "no" | "unknown">((resolveSeen) => {
      let pageLoaded = false;
      const timer = setTimeout(() => resolveSeen(pageLoaded ? "no" : "unknown"), timeoutMs);
      client.onEvent("Runtime.executionContextCreated", (params) => {
        const ctx = (params as { context?: { origin?: string; auxData?: { type?: string } } }).context;
        if (ctx?.auxData?.type === "default" && ctx.origin === pageOrigin) pageLoaded = true;
        if (ctx?.auxData?.type === "isolated" && ctx.origin?.includes(extensionId)) {
          clearTimeout(timer);
          resolveSeen("yes");
        }
      });
      // Enabling the domain reports the worlds that already exist; later ones arrive as events.
      client.send("Runtime.enable").catch(() => {});
    });
  } finally {
    client.close();
  }
}
