// `extkit build|pack|bundle`: split out of cli.ts.
import type { BrowserTarget, ManifestVersion } from "../../types";
import { auditExtension } from "../../quality";
import { buildExtension, findAffectedExtensions, type BuildSessionCache } from "../../build";
import { createSubmissionBundle, formatPackFilename, getPackFileExtension, zipDirectory } from "../../publish/pack";
import { existsSync } from "node:fs";
import { getLastPublishedManifestPath } from "../../publish";
import { dirname, join, resolve } from "node:path";
import { loadConfig, saveProjectDefaults } from "../../config";
import { parsePlasmoTargetSpec } from "../../compat/plasmo";
import type { CliContext } from "./context";
import { ALL_APPS } from "../../build/apps";
import { describeChange } from "../../build/build-info";

export async function runBuild(ctx: CliContext): Promise<void> {
  if (ctx.allApps) {
    const names = (await loadConfig(ctx.targetDir, { mode: ctx.mode, app: ALL_APPS })).appNames;
    if (!names) {
      console.error("--all-apps needs \"apps\" in the config (src/shared and src/apps/<name>).");
      process.exit(2);
    }
    for (const name of names) {
      console.log(`[extkit] app ${name}`);
      process.env["EXTKIT_APP"] = name;
      await runBuild({ ...ctx, allApps: false, app: name });
    }
    return;
  }
  const { targetDir, browser, manifestVersion, all, matrix, analyze, debug, mode, filterEntrypoints, rawTarget, targetsList, dropConsole, vendorVersion, saveDefaults, copyIgnore, compileIgnore, affected, changedRaw } = ctx;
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
    // `--all` builds the project's `targets` when it has some, like `pack --all`; the fixed list is for projects without.
    !matrix && (all || (!browser && !manifestVersion)) && !explicitTargetSpecs
      ? (await loadConfig(targetDir, { mode })).targets
      : undefined;
  const activeTargetSpecs = explicitTargetSpecs ?? configTargets;
  const runs: Array<{ b?: BrowserTarget | undefined; mv?: ManifestVersion | undefined }> = activeTargetSpecs?.length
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
      if (ctx.json) {
        // One line per build, for scripts (the Playwright helper reads `outDir` from it).
        // The browser and manifest version that were built, also when the flags were not given.
        const built = (await Bun.file(result.manifestPath).json().catch(() => ({}))) as { manifest_version?: number };
        console.log(
          JSON.stringify({
            browser: b ?? result.browser,
            manifestVersion: mv ?? built.manifest_version ?? null,
            outDir: result.outDir,
            manifestPath: result.manifestPath,
            durationMs: result.durationMs,
            files: result.outputs.length,
            // --analyze with --json: the sizes are part of the same line, so stdout stays one JSON document per build.
            ...(analyze
              ? { sizes: result.outputs.map((p) => ({ file: p.slice(result.outDir.length + 1).replaceAll("\\", "/"), bytes: Bun.file(p).size })).sort((x, y) => y.bytes - x.bytes) }
              : {}),
          }),
        );
      } else {
        console.log(
          `extkit build (${b ?? "default"}${mv ? ` mv${mv}` : ""}) complete in ${result.durationMs}ms -> ${result.outDir} (${result.outputs.length} files)`,
        );
        if (result.background) console.log(`  background: ${result.background}`);
        if (result.sincePrevious) console.log(`  ${describeChange(result.sincePrevious)}`);
      }
    if (analyze && !ctx.json) {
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
  return;
}

export async function runPack(ctx: CliContext): Promise<void> {
  if (!ctx.all) return runPackOne(ctx);
  if (ctx.fromBuildDir || ctx.zipPath) {
    console.error("extkit pack --all cannot be combined with --from-build or --zip: each browser needs its own build and file.");
    process.exit(2);
  }
  const { devBrowsers } = await import("./dev");
  // One cache for every browser, so a finding that is the same in each is printed once, like `build --all`.
  const sessionCache: BuildSessionCache = { entrypointsByDir: new Map(), tailwindPlugins: new Map(), autoFrameworks: new Map() };
  for (const browser of await devBrowsers(ctx.targetDir, [], true, undefined)) {
    await runPackOne({ ...ctx, browser, all: false }, sessionCache);
  }
}

async function runPackOne(ctx: CliContext, sessionCache?: BuildSessionCache): Promise<void> {
  const { targetDir, browser, manifestVersion, prevManifestPath, zipPath, fromBuildDir, allowEscalation, vendorVersion, filenameTemplate, copyIgnore, compileIgnore } = ctx;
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
      ...(sessionCache ? { sessionCache } : {}),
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
      name?: string | undefined;
      version?: string | undefined;
    };
    const fileName = formatPackFilename(filenameTemplate, {
      name: manifestJson.name ?? "extension",
      version: manifestJson.version ?? "0.1.0",
      vendor: effectiveBrowser,
      ext,
    });
    outZip = resolve(dirname(packOutDir), fileName);
  } else {
    outZip = `${packOutDir}.${ext}`;
  }
  await zipDirectory(packOutDir, outZip);
  if (ctx.json) console.log(JSON.stringify({ browser: effectiveBrowser ?? null, archive: outZip, outDir: packOutDir }));
  else console.log(`extkit pack complete -> ${outZip}`);
  return;
}

export async function runBundle(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, prevManifestPath, zipPath, vendorVersion, copyIgnore, compileIgnore, sourcePackages } = ctx;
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
  const configured = sourcePackages.length > 0 ? [] : ((await loadConfig(targetDir, { browser: effectiveBrowser })).sourcePackages ?? []);
  const bundle = await createSubmissionBundle({
    rootDir: targetDir,
    sourcePackages: [...sourcePackages, ...configured],
    archivePath: resolvedArchive,
    browser: effectiveBrowser,
    prevManifestPath,
  });
  console.log(JSON.stringify(bundle, null, 2));
  return;
}
