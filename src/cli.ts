#!/usr/bin/env bun
import { existsSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import pkg from "../package.json";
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
  publishExtension,
  saveLastPublishedManifest,
  type PublishTarget,
} from "./publish";
import { startMcpServer } from "./mcp-server";
import { migratePlasmoProject } from "./plasmo";
import { migrateWxtProject } from "./wxt-migrate";
import {
  detectSourceFramework,
  migrateCrxjsProject,
  migrateExtensionJsProject,
  resolveExtensionPackageRoot,
  type SourceFramework,
} from "./extensionjs-migrate";
import { inspectAgentTools } from "./webmcp";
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
  let target: PublishTarget = "chrome";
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
    } else if (arg === "--target") {
      const val = requireValue(arg, i++);
      if (!validTargets.has(val as PublishTarget)) {
        console.error(`Invalid publish target "${val}". Expected: ${[...validTargets].join(", ")}`);
        process.exit(2);
      }
      target = val as PublishTarget;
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
      if (f === "wxt" || f === "plasmo" || f === "extension" || f === "crxjs") from = f;
      else if (f === "extension.js" || f === "extensionjs") from = "extension";
      else {
        console.error(`Invalid --from "${f}". Expected: wxt, plasmo, extension, crxjs`);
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
    target,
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
  target,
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
    const res = await initProject(targetDir, template, { force, nativeHost });
    console.log(`Initialized bunext (${res.template}) in ${res.rootDir}`);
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
      console.log(`[bunext] Saved defaults to ${savedPath}`);
    }
    const dev = await startDevServer(targetDir, { browser, manifestVersion, open, port });
    console.log(
      `[bunext dev] watching ${targetDir} (ws://127.0.0.1:${dev.port}/__bunext_reload)${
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
      console.log(`[bunext] Saved defaults to ${savedPath}`);
    }
    const runs: Array<{ b?: BrowserTarget; mv?: ManifestVersion }> = matrix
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
          sessionCache,
        });
        console.log(
          `bunext build (${b ?? "default"}${mv ? ` mv${mv}` : ""}) complete in ${result.durationMs}ms -> ${result.outDir} (${result.outputs.length} files)`,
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
          ? "bunext pack blocked due to permission escalation. Pass --allow-escalation to override."
          : "bunext pack blocked due to audit errors.",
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
    console.log(`bunext pack complete -> ${outZip}`);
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
import { launchTestExtension } from "bunext/testing";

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
      console.log(`[bunext test] Scaffolded starter E2E test -> ${scaffoldPath}`);
    }
    const proc = Bun.spawn([process.execPath, "test", ...bunTestArgs], {
      cwd: testCwd,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        BUNEXT_ROOT_DIR: testCwd,
        ...(testBrowser ? { BUNEXT_TEST_BROWSER: testBrowser } : {}),
      },
    });
    process.exit(await proc.exited);
  }
  case "publish": {
    let resolvedZipPath = zipPath;
    if (!resolvedZipPath) {
      // Build + pack automatically when no --zip is supplied, so `bunext publish`
      // is reachable without a separate build/pack step (closes the B12 gap).
      const pubBrowser: BrowserTarget = target === "firefox" ? "firefox" : "chrome";
      const buildRes = await buildExtension(targetDir, { browser: pubBrowser, manifestVersion });
      const ext = pubBrowser === "firefox" ? "xpi" : "zip";
      resolvedZipPath = `${buildRes.outDir}.${ext}`;
      await zipDirectory(buildRes.outDir, resolvedZipPath);
      console.log(`[bunext publish] built + packed -> ${resolvedZipPath}`);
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
          ? "bunext publish blocked due to permission escalation. Pass --allow-escalation to override."
          : "bunext publish blocked due to audit errors.",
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
    console.log(JSON.stringify(report, null, 2));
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
    console.log(JSON.stringify(report, null, 2));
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
        const pDir = join(cfg.rootDir, ".bunext", `profile-${b}`);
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
    console.log(`bunext prepare complete -> ${res.bunextDir}`);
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
    console.log(JSON.stringify(report, null, 2));
    if (!report.ready) process.exit(1);
    break;
  }
  case "inspect": {
    const query = positionals[0];
    if (!query) {
      console.error("Usage: bunext inspect <entrypoint> [dir]");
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
      console.error("Usage: bunext parity <wxtOutDir> [bunextOutDir]");
      process.exit(2);
    }
    const actualDir =
      positionals[1] ?? (await loadConfig(process.cwd(), { browser, manifestVersion })).outDir;
    const report = await compareBuildOutputs(expectedDir, actualDir);
    console.log(JSON.stringify(report, null, 2));
    if (!report.compatible) process.exit(1);
    break;
  }
  case "rehearse": {
    const expectedDir = positionals[0];
    const actualDir = positionals[1];
    if (!expectedDir || !actualDir) {
      console.error("Usage: bunext rehearse <wxtOutDir> <bunextOutDir> [--browser chrome|firefox]");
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
      console.error("Usage: bunext upgrade-rehearse <prevOutDir> <nextOutDir> [--browser chrome|firefox]");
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
          : sourceFramework === "extension"
            ? await migrateExtensionJsProject(effectiveTargetDir, { dryRun: cliDryRun, mv2ToMv3 })
            : await migrateWxtProject(effectiveTargetDir, { dryRun: cliDryRun });
    console.log(JSON.stringify({ framework: sourceFramework, ...res }, null, 2));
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
    console.log(JSON.stringify(smoke, null, 2));
    if (!smoke.passed) process.exit(1);
    break;
  }
  case "verify-determinism": {
    const det = await verifyDeterministicBuild(targetDir, { browser, manifestVersion });
    console.log(JSON.stringify(det, null, 2));
    if (!det.deterministic) process.exit(1);
    break;
  }
  case "version":
  case "--version":
  case "-v":
    console.log(`bunext v${pkg.version}`);
    break;
  case "help": {
    console.log(`bunext v${pkg.version} (Bun ${Bun.version})

Usage:
  bunext init [dir] [--template vanilla-ts|react-ts|vue-ts|svelte-ts|solid-ts|webmcp] [--native-host] [--force]
  bunext dev [dir] [--browser chrome|firefox|safari] [--port 3000] [--open [popup|options|sidepanel]]
  bunext build [dir] [--browser chrome|firefox|safari] [--mv 2|3] [--all] [--matrix] [--analyze] [--drop-console]
  bunext pack [dir] [--browser chrome|firefox|safari] [--mv 2|3] [--from-build <dir>] [--zip <path>] [--prev old-manifest.json] [--allow-escalation]
  bunext publish --target <chrome|firefox|edge> --zip <path> [--channel listed|unlisted|beta] [--against-store firefox] [--prev old-manifest.json] [--allow-escalation] [--poll] [--dry-run]
  bunext inspect <entrypoint> [dir] [--browser chrome|firefox|safari] [--mv 2|3]
  bunext parity <expectedOutDir> [actualOutDir] [--browser chrome|firefox|safari] [--mv 2|3]
  bunext listing [dir] [--browser chrome|firefox|safari] [--write]
  bunext test [dir] [--browser chrome|firefox] [bun-test-args...]
  bunext audit [dir] [--prev old-manifest.json] [--fix]
  bunext doctor [dir]
  bunext env [dir] [--browser chrome|firefox|safari] [--mv 2|3]
  bunext clean [dir] [--profile] [--all]
  bunext mcp [dir]
  bunext check [wxt-dir]
  bunext migrate [dir] [--from wxt|plasmo|extension|crxjs] [--mv2-to-mv3] [--write] [--dry-run]
  bunext prepare [dir]
  bunext version

Examples:
  bunext init my-ext --template react-ts
  bunext dev --open popup
  bunext build --analyze
  bunext pack --from-build dist/chrome-mv3
  bunext inspect background
  bunext parity .output/chrome-mv3 dist/chrome-mv3`);
    break;
  }
  default:
    console.error(`Unknown command: "${command}". Run \`bunext --help\` for usage.`);
    process.exit(2);
}
