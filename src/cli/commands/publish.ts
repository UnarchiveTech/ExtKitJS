// `extkit publish`: split out of cli.ts.
import type { BrowserTarget } from "../../types";
import { auditExtension } from "../../quality";
import { buildExtension } from "../../build";
import { existsSync } from "node:fs";
import { fetchStoreManifest, getLastPublishedManifestPath, generateStorePublishWorkflow, publishExtension, saveLastPublishedManifest } from "../../publish";
import { join } from "node:path";
import { loadConfig } from "../../config";
import { readZipEntry, zipDirectory } from "../../publish/pack";
import { convertSafariExtension, resolveSafariProjectLocation } from "../../publish/safari";
import { publishSafari } from "../../publish/safari-publish";
import { generateSafariPublishWorkflow } from "../../publish/safari-workflow";
import { formatReleaseDiff } from "../../quality/release-diff";
import type { CliContext } from "./context";

/** The audit found something that stops a publish. The details were already printed. */
class PublishBlockedError extends Error {}

/** Which stores have all the credentials they need in the environment (what `publish --all` uploads to). */
export function storesWithCredentials(env: NodeJS.ProcessEnv = process.env): Array<"chrome" | "firefox" | "edge"> {
  const has = (...names: string[]) => names.every((n) => Boolean(env[n]));
  return [
    ...(has("CWS_EXTENSION_ID", "CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN") ? (["chrome"] as const) : []),
    ...(has("AMO_ADDON_ID", "AMO_JWT_ISSUER", "AMO_JWT_SECRET") ? (["firefox"] as const) : []),
    ...(has("EDGE_PRODUCT_ID", "EDGE_CLIENT_ID", "EDGE_API_KEY") ? (["edge"] as const) : []),
  ];
}

/**
 * `extkit publish --targets chrome,firefox,edge` or `--all`: the same publish for each store, one after another.
 * A store that fails does not stop the others; the summary says which failed and the exit code is 1 if any did.
 */
async function publishMany(ctx: CliContext): Promise<void> {
  const valid = new Set(["chrome", "firefox", "edge"]);
  const asked = ctx.all ? storesWithCredentials() : ctx.targetsList;
  const bad = asked.filter((t) => !valid.has(t));
  if (bad.length > 0) {
    console.error(`Cannot publish to ${bad.join(", ")} with --targets. Use chrome, firefox or edge (Safari has its own flow: \`extkit publish --target safari\`).`);
    process.exit(2);
  }
  if (ctx.zipPath) {
    console.error("--zip names one package, so it cannot be used with several stores. Leave it out and extkit builds one for each.");
    process.exit(2);
  }
  const stores = [...new Set(asked)] as Array<"chrome" | "firefox" | "edge">;
  if (stores.length === 0) {
    console.error("No store has its credentials set. See the environment variables in the publishing guide, or name stores with --targets chrome,firefox,edge.");
    process.exit(2);
  }
  const outcome: Record<string, { ok: boolean; error?: string }> = {};
  for (const store of stores) {
    console.log(`[extkit publish] ${store}`);
    try {
      await publishOne({ ...ctx, target: store, targetsList: [], all: false, zipPath: undefined });
      outcome[store] = { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outcome[store] = { ok: false, error: message };
      console.error(`[extkit publish] ${store} failed: ${message}`);
    }
  }
  const failed = Object.entries(outcome).filter(([, v]) => !v.ok).map(([k]) => k);
  console.log(JSON.stringify({ ok: failed.length === 0, stores: outcome }, null, 2));
  if (failed.length > 0) process.exit(1);
}

export async function runPublish(ctx: CliContext): Promise<void> {
  if (ctx.target !== "safari" && !ctx.initCi && (ctx.all || ctx.targetsList.length > 0)) return publishMany(ctx);
  try {
    await publishOne(ctx);
  } catch (err) {
    if (err instanceof PublishBlockedError) process.exit(1);
    throw err;
  }
}

async function publishOne(ctx: CliContext): Promise<void> {
  const { targetDir, manifestVersion, prevManifestPath, target, zipPath, dryRun, poll, channel, allowEscalation, againstStore } = ctx;
  if (ctx.initCi && target === "safari") {
    const wf = await generateSafariPublishWorkflow({ rootDir: targetDir, write: true });
    console.log(`[extkit publish] Generated Safari publish GitHub Action -> ${wf.path}`);
    console.log("Add these repository secrets: APPLE_TEAM_ID, APPSTORE_API_KEY_ID, APPSTORE_API_ISSUER_ID, and APPSTORE_API_KEY_P8 (the contents of the AuthKey .p8 file).");
    return;
  }
  if (ctx.initCi) {
    const wf = await generateStorePublishWorkflow({ rootDir: targetDir, write: true });
    console.log(`[extkit publish] Generated store publish GitHub Action -> ${wf.path}`);
    return;
  }
  if (target === "safari") return publishSafariCommand(ctx);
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
  // A dry run still makes this one read-only request (it is what the permission check compares with); it never uploads.
  if (againstStore && dryRun) console.log(`[extkit publish] dry run: reading the current ${againstStore} listing (read-only) to compare permissions.`);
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
    const why =
      audit.escalatedPermissions.length > 0 && !allowEscalation
        ? "extkit publish blocked due to permission escalation. Pass --allow-escalation to override."
        : "extkit publish blocked due to audit errors.";
    console.error(why);
    throw new PublishBlockedError(why);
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
  return;
}

/** `extkit publish --target safari`: build for Safari, convert if needed, then archive and upload with xcodebuild. */
async function publishSafariCommand(ctx: CliContext): Promise<void> {
  const { targetDir, manifestVersion, dryRun, developmentTeam, projectLocation, buildNumber, noUpload, ios, json } = ctx;
  const cfg = await loadConfig(targetDir, { browser: "safari", manifestVersion });
  const location = resolveSafariProjectLocation(cfg.rootDir, projectLocation ?? cfg.safari?.projectLocation);
  const built = await buildExtension(targetDir, { browser: "safari", manifestVersion });
  const team = developmentTeam ?? cfg.safari?.developmentTeam ?? "";
  const lastPub = getLastPublishedManifestPath(targetDir, "safari");
  const audit = await auditExtension(targetDir, {
    browser: "safari",
    manifestVersion,
    ...(existsSync(lastPub) ? { prevManifestPath: lastPub } : {}),
  });
  const errors = audit.findings.filter((f) => f.level === "error" && f.code !== "HOST_PERMISSION_ESCALATION");
  if (errors.length > 0) {
    console.error(errors.map((f) => `  ${f.code}: ${f.message}`).join("\n"));
    console.error("extkit publish blocked due to audit errors.");
    process.exit(1);
  }
  if (audit.releaseDiff && !json) console.log(formatReleaseDiff(audit.releaseDiff));
  const manifest = (await Bun.file(built.manifestPath).json().catch(() => ({}))) as { version?: unknown };
  if (process.platform === "darwin") {
    const converted = await convertSafariExtension({
      outDir: built.outDir,
      appName: cfg.safari?.appName ?? String(cfg.manifest.name ?? "Extension"),
      ...(cfg.safari?.bundleId ? { bundleIdentifier: cfg.safari.bundleId } : {}),
      developmentTeam: team,
      projectLocation: location,
      ...(cfg.safari?.macOsOnly ? { macOsOnly: true } : {}),
      forceRegenerate: true,
    });
    if (!converted.ok) {
      console.error(converted.message);
      process.exit(1);
    }
  }
  const res = await publishSafari({
    projectLocation: location,
    developmentTeam: team,
    version: String(manifest.version ?? cfg.manifest.version ?? ""),
    ...(buildNumber ? { buildNumber } : {}),
    ...(ios ? { platform: "ios" as const } : {}),
    ...(noUpload ? { noUpload: true } : {}),
    ...(dryRun ? { dryRun: true } : {}),
  });
  if (res.ok && !dryRun && res.stage === "uploaded") {
    await saveLastPublishedManifest(targetDir, join(built.outDir, "manifest.json"), "safari");
  }
  if (json) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(res.ok ? res.message : `[extkit publish] ${res.message}`);
    if (dryRun && res.commands) for (const c of res.commands) console.log("  " + c.join(" "));
  }
  if (!res.ok) process.exit(1);
}
