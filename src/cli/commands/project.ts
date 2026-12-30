// `extkit env|clean|prepare|listing|mcp|capabilities|telemetry`: split out of cli.ts.
import pkg from "../../../package.json";
import { assertSafeOutDir } from "../../build";
import { clearTelemetry, getTelemetryStatus, setTelemetryEnabled } from "../../util/telemetry";
import { discoverEntrypoints } from "../../build/entrypoints";
import { existsSync } from "node:fs";
import { generateStoreListing } from "../../publish/listing";
import { getCompatibilityMatrix } from "../../browsers/adapters";
import { inspectAgentTools } from "../../runtime/webmcp";
import { join } from "node:path";
import { loadConfig } from "../../config";
import { prepareProject } from "../../project/prepare";
import { rm } from "node:fs/promises";
import { startMcpServer } from "../../mcp/server";
import { formatMcpToolTestReport, runMcpToolTest } from "../../mcp/tool-test";
import { buildExtension } from "../../build";
import { printReport } from "../ui";
import type { CliContext } from "./context";

export async function runEnv(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion } = ctx;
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
  return;
}

export async function runClean(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, all, profile } = ctx;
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
  return;
}

export async function runPrepare(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion } = ctx;
  const res = await prepareProject(targetDir, { browser, manifestVersion });
  if (ctx.json) console.log(JSON.stringify({ extkitDir: res.extkitDir }));
  else console.log(`extkit prepare complete -> ${res.extkitDir}`);
  return;
}

export async function runListing(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, write } = ctx;
  const res = await generateStoreListing(targetDir, { browser, manifestVersion, write });
  if (ctx.json) console.log(JSON.stringify({ written: Boolean(write), path: write ? res.outPath : null, markdown: res.markdown }));
  else console.log(write ? `Wrote store listing -> ${res.outPath}` : res.markdown);
  return;
}

export async function runMcp(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, serve } = ctx;
  if (serve) {
    await startMcpServer(targetDir);
    return;
  }
  const cfg = await loadConfig(targetDir, { browser, manifestVersion });
  const tools = await inspectAgentTools(cfg.srcDir);
  console.log(JSON.stringify({ count: tools.length, tools }, null, 2));
  return;
}

export async function runMcpTest(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, json, staticOnly, mcpCall, mcpInput, smokeUrls, headed } = ctx;
  const cfg = await loadConfig(targetDir, { browser, manifestVersion });
  let parsedInput: Record<string, unknown> | undefined;
  if (mcpInput !== undefined) {
    const raw = JSON.parse(mcpInput) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("--input must be a JSON object.");
    }
    parsedInput = raw as Record<string, unknown>;
  }
  const outDir = staticOnly
    ? undefined
    : existsSync(join(cfg.outDir, "manifest.json"))
      ? cfg.outDir
      : (await buildExtension(targetDir, { browser, manifestVersion })).outDir;
  const report = await runMcpToolTest(cfg.srcDir, {
    rootDir: targetDir,
    outDir,
    browser,
    url: smokeUrls[0],
    staticOnly,
    call: mcpCall,
    input: parsedInput,
    headed,
  });
  printReport(report, json, (data) => formatMcpToolTestReport(data));
  if (!report.ok) process.exit(1);
}

export async function runCapabilities(ctx: CliContext): Promise<void> {
  const { positionals, tier, rawTarget } = ctx;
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
  return;
}

export async function runTelemetry(ctx: CliContext): Promise<void> {
  const { targetDir, positionals, json } = ctx;
  const sub = positionals[0] ?? "status";
  if (sub === "enable") await setTelemetryEnabled(true, targetDir);
  else if (sub === "disable") await setTelemetryEnabled(false, targetDir);
  else if (sub === "clear") await clearTelemetry(targetDir);
  const status = await getTelemetryStatus(targetDir);
  if (json) console.log(JSON.stringify(status, null, 2));
  else console.log(`Telemetry ${status.enabled ? "enabled" : "disabled"} (${status.eventCount} local events) at ${status.path}`);
  return;
}
