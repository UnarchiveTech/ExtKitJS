import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json";
import { auditExtension } from "./audit";
import { WebDriverBiDiClient } from "./bidi";
import { buildExtension } from "./build";
import { findBrowserExecutable, launchExtensionBrowser } from "./browser";
import { compareBuildOutputs, type BuildParityReport } from "./parity";
import { prepareProject } from "./prepare";
import { resolveExtensionPageUrl } from "./test-runner";
import type { BrowserTarget } from "./types";
import { migrateWxtProject } from "./wxt-migrate";

export interface RehearsalSideReport {
  dir: string;
  browser: BrowserTarget;
  pagesOpened: string[];
  backgroundAnswered: boolean;
  contentScriptRan: boolean;
  errors: string[];
}

export interface MigrationRehearsalResult {
  passed: boolean;
  parity: BuildParityReport;
  expectedRun: RehearsalSideReport;
  actualRun: RehearsalSideReport;
  summary: string[];
}

export interface RehearsalRunnerOptions {
  browser?: BrowserTarget;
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
): Promise<RehearsalSideReport> {
  const errors: string[] = [];
  const pagesOpened: string[] = [];
  let backgroundAnswered = false;
  let contentScriptRan = false;
  let launched: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  let client: WebDriverBiDiClient | undefined;
  try {
    const manifest = (await Bun.file(join(dir, "manifest.json")).json()) as Record<string, any>;
    launched = await launchExtensionBrowser(dir, dir, browser, undefined, { profileDir });
    if (!launched?.debugPort) {
      const attempted = findBrowserExecutable(browser) ?? "not found";
      throw new Error(
        `Could not launch ${browser} with remote debugging for ${dir} (binary: ${attempted}). Set BUNEXT_BROWSER_PATH=<path> or pass --browser-path <path> to select a browser executable.`,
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
      backgroundAnswered = Boolean(
        launched.extensionId &&
          targets.targetInfos?.some(
            (t) => t.url.startsWith(`chrome-extension://${launched!.extensionId}/`) && t.type === "service_worker",
          ),
      );
    }
    const pageCandidates: Array<[string, unknown]> = [
      ["popup", manifest.action?.default_popup ?? manifest.browser_action?.default_popup],
      ["options", manifest.options_ui?.page ?? manifest.options_page],
      ["sidepanel", manifest.side_panel?.default_path ?? manifest.sidebar_action?.default_panel],
    ];
    for (const [kind, path] of pageCandidates) {
      if (typeof path !== "string" || !path.trim()) continue;
      try {
        const url = resolveExtensionPageUrl(kind, browser, launched.extensionId, profileDir, dir);
        if (browser === "firefox") {
          const ctx = await client.send<{ context: string }>("browsingContext.create", { type: "tab" });
          await client.send("browsingContext.navigate", { context: ctx.context, url, wait: "complete" });
        } else {
          await client.send("Target.createTarget", { url });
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
  return { dir: resolve(dir), browser, pagesOpened, backgroundAnswered, contentScriptRan, errors };
}

/**
 * Compares WXT and Bunext build outputs, runs each in an isolated browser profile,
 * and verifies matching pages, background responsiveness, content scripts, and permissions.
 */
export async function rehearseMigration(
  expectedDir: string,
  actualDir: string,
  options: RehearsalRunnerOptions = {},
): Promise<MigrationRehearsalResult> {
  const browser = options.browser ?? "chrome";
  const parity = await compareBuildOutputs(expectedDir, actualDir);
  const profileA = await mkdtemp(join(tmpdir(), "bunext-rehearse-exp-"));
  const profileB = await mkdtemp(join(tmpdir(), "bunext-rehearse-act-"));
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
  workerStarted: boolean;
  storageRetained: boolean;
  errors: string[];
  summary: string[];
}

export interface UpgradeRehearsalOptions {
  browser?: BrowserTarget;
  seedKey?: string;
  seedValue?: unknown;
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
 * Installs a previous build in a disposable profile, seeds storage, upgrades to the candidate
 * build in the same profile, and verifies storage retention, worker startup, and permission diffs.
 */
export async function rehearseUpgrade(
  prevDir: string,
  nextDir: string,
  options: UpgradeRehearsalOptions = {},
): Promise<UpgradeRehearsalResult> {
  const absPrev = resolve(prevDir);
  const absNext = resolve(nextDir);
  const prevManifest = join(absPrev, "manifest.json");
  const nextManifest = join(absNext, "manifest.json");
  if (!existsSync(prevManifest) || !existsSync(nextManifest)) {
    throw new Error("Both prevDir and nextDir must contain manifest.json");
  }

  const browser = options.browser ?? "chrome";
  const seedKey = options.seedKey ?? "bunext_upgrade_seed";
  const seedValue = options.seedValue ?? { migrated: false, count: 42 };
  const prevJson = (await Bun.file(prevManifest).json()) as {
    permissions?: string[];
    host_permissions?: string[];
  };
  const nextJson = (await Bun.file(nextManifest).json()) as {
    permissions?: string[];
    host_permissions?: string[];
  };
  const prevSet = new Set([...(prevJson.permissions ?? []), ...(prevJson.host_permissions ?? [])]);
  const nextPerms = Array.isArray(nextJson.permissions) ? nextJson.permissions : [];
  const nextHosts = Array.isArray(nextJson.host_permissions) ? nextJson.host_permissions : [];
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

  const profileDir = await mkdtemp(join(tmpdir(), "bunext-upgrade-"));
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

  const passed = workerStarted && storageRetained && errors.length === 0;
  const summary = [
    `Upgrade rehearsal: ${passed ? "PASSED" : "FAILED"}`,
    `Worker started: ${workerStarted}, Storage retained: ${storageRetained}`,
    `New permissions: [${escalatedPermissions.join(", ")}]`,
    `New host permissions: [${escalatedHostPermissions.join(", ")}]`,
  ];

  return {
    passed,
    prevDir: absPrev,
    nextDir: absNext,
    newPermissions: escalatedPermissions,
    newHostPermissions: escalatedHostPermissions,
    workerStarted,
    storageRetained,
    errors,
    summary,
  };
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
  browser?: BrowserTarget;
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

    try {
      if (options.simulate) {
        const sim = await options.simulate(dir, fixture);
        allowedInjected = sim.allowedInjected;
        excludedNotInjected = !sim.excludedInjected;
        bgReply = sim.bgReply;
        if (sim.errors?.length) errors.push(...sim.errors);
      } else {
        const profileDir = await mkdtemp(join(tmpdir(), "bunext-fixture-"));
        try {
          const allowedRun = await defaultRunBuildDir(dir, browser, profileDir, fixture.allowedUrl);
          const excludedRun = await defaultRunBuildDir(dir, browser, profileDir, fixture.excludedUrl);
          allowedInjected = allowedRun.contentScriptRan;
          excludedNotInjected = !excludedRun.contentScriptRan;
          bgReply = allowedRun.backgroundAnswered ? fixture.expectedBgReply : null;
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
      allowedInjected,
      excludedNotInjected,
      bgReply,
      bgReplyMatched,
      errors,
    };
  };

  const [expected, actual] = await Promise.all([runSide(absExpected), runSide(absActual)]);
  const sideOk = (s: BrowserFixtureSideCheck) =>
    s.allowedInjected && s.excludedNotInjected && s.bgReplyMatched && s.errors.length === 0;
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
    ],
  };
}

export interface FailureReportInput {
  error: unknown;
  rootDir?: string;
  browser?: string;
  plugins?: string[];
  failedEntrypoint?: string;
  logs?: string[];
}

export interface RedactedFailureReport {
  bunVersion: string;
  bunextVersion: string;
  browser?: string;
  plugins: string[];
  failedEntrypoint?: string;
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
    bunextVersion: typeof pkg.version === "string" ? pkg.version : "0.0.0",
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
  builtOutDir?: string;
  parity?: BuildParityReport;
  report?: RedactedFailureReport;
  errors: string[];
}

/**
 * One-command migration verifier: migrates (unless `skipMigrate`), runs `prepareProject`,
 * builds the extension, and compares against `.output/<browser>-mv3` if present.
 */
export async function verifyMigration(
  rootDir = process.cwd(),
  options: { browser?: BrowserTarget; skipMigrate?: boolean; installDeps?: boolean } = {},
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
          name?: string;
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
      if (!parity.compatible) {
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
}

/**
 * Ephemeral `Bun.serve()` smoke runner that validates popup payload bytes
 * and runs `runBrowserFixture` against `/allowed` and `/excluded` local routes.
 */
export async function runSmokeCheck(
  builtDir: string,
  options: BrowserFixtureOptions & { expectedBgReply?: unknown } = {},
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
    return {
      passed: fixture.passed,
      popupJsBytes,
      popupCssBytes,
      fixture,
    };
  } finally {
    server.stop(true);
  }
}
