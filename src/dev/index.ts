import { waitForInjections } from "./reload-wait";
import { createChangeFilter } from "./change-filter";
import { describeError } from "../cli/help";
import { existsSync, realpathSync, statSync, watch } from "node:fs";
import { planDevReload } from "./plan";
import { join, resolve, sep } from "node:path";
import { WebDriverBiDiClient } from "../browsers/bidi";
import { browserFamily, evalInBrowserTab, launchExtensionBrowser, navigateBrowserTab, refreshUnpackedExtension, reloadWebPages } from "../browsers/browser";
import { buildExtension, type BuildOptions, type BuildSessionCache } from "../build";
import { DEV_CONTENT_REGISTRATIONS_FILE } from "../build/manifest";
import { loadConfig } from "../config";
import { startControlBridge, type ControlBridgeHandle } from "./control-bridge";
import { appendEvent, getEventLogPath, resetEventLog } from "./event-log";
import { removeReadyFile, writeReadyFile } from "./ready-file";
import { mapChangedToStage } from "../build/apps";
import { installOnDevice } from "../browsers/devices";
import { resolveExtensionPageUrl } from "../testing/runner";
import type { BuildResult } from "../types";

export interface DevOptions extends BuildOptions {
  open?: boolean | string;
  port?: number | undefined;
  device?: boolean | string;
  /** `--chromium-binary`: Chrome/Edge/Opera executable to launch. */
  chromiumBinary?: string | undefined;
  /** `--gecko-binary`: Firefox executable to launch. */
  geckoBinary?: string | undefined;
}

export interface DevTimelineEvent {
  timestamp: string;
  kind: "build" | "build-failed" | "reload" | "sw-startup" | "popup-error" | "content-injection" | "content-injection-failed" | "content-injection-skipped";
  target?: string | undefined;
  url?: string;
  frame?: string;
  world?: string | undefined;
  error?: string;
  durationMs?: number;
}

export interface DevServerHandle {
  port: number;
  outDir: string;
  browserPid?: number | undefined;
  extensionId?: string | undefined;
  openedUrl?: string | undefined;
  controlBridge?: ControlBridgeHandle;
  getTimeline: () => DevTimelineEvent[];
  recordEvent: (event: Omit<DevTimelineEvent, "timestamp">) => DevTimelineEvent;
  rebuild: (changed?: string | string[]) => Promise<void>;
  stop: () => void;
}

export type DevChangeKind =
  | "no-change"
  | "css-swap"
  | "html-reload"
  | "content-script-reload"
  | "extension-reload";

export interface DevModeChange {
  kind: DevChangeKind;
  target?: string | undefined;
}

/**
 * How long the watcher waits for more changes before it rebuilds. One save can touch several files a few milliseconds
 * apart (a formatter, a code generator), and they should be one build; anything longer is time added to every save.
 */
export const DEV_DEBOUNCE_MS = 20;

/** How often the dev server speaks to its clients so an idle extension service worker is not stopped (Chrome: ~30 s). */
export const DEV_KEEPALIVE_MS = 15_000;

const UI_ENTRYPOINT_KINDS = ["popup", "options", "sidepanel", "newtab", "devtools", "sandbox", "offscreen"] as const;

/**
 * Decides how much of the extension a single changed file should reload.
 *
 * The rule is "when unsure, reload everything": only files that are unambiguously one
 * entrypoint's own sources get a targeted update. Shared code (`src/shared/content/x.ts`,
 * `src/utils/options.ts`, ...) is never mistaken for an entrypoint because matching is anchored
 * to the `entrypoints/` directory (or the explicit `*.content.*` naming convention).
 */
export function classifyDevChange(changedFile?: string): DevModeChange {
  if (!changedFile) return { kind: "extension-reload" };
  const norm = changedFile.replaceAll("\\", "/");
  const isContentEntry =
    norm.includes(".content.") ||
    norm.includes(".content/") ||
    /(?:^|\/)entrypoints\/content(?:\.[^/]+|\/)/.test(norm);
  if (isContentEntry) {
    return { kind: "content-script-reload", target: "content" };
  }
  const isCss = /\.(css|scss|less|pcss)$/.test(norm);
  for (const kind of UI_ENTRYPOINT_KINDS) {
    if (new RegExp(`(?:^|/)entrypoints/${kind}(?:\\.|/)`).test(norm)) {
      return { kind: isCss ? "css-swap" : "html-reload", target: kind };
    }
  }
  if (isCss) return { kind: "css-swap" };
  return { kind: "extension-reload", target: norm.includes("background") ? "background" : undefined };
}

/** Whether a reload message makes the extension's worker reload the whole extension (as opposed to one page or a stylesheet). */
export function reloadsWholeExtension(payload: string): boolean {
  if (payload === "reload") return true;
  try {
    const msg = JSON.parse(payload) as { type?: string; target?: string; external?: boolean };
    return msg.type === "reload" && !msg.external && (!msg.target || ["background", "manifest", "content"].includes(msg.target));
  } catch {
    return false;
  }
}

export function shouldIgnoreDevFile(normalizedPath: string): boolean {
  const norm = normalizedPath.replaceAll("\\", "/");
  return (
    norm.includes(".__extkit_stage_") ||
    norm.includes(".__extkit_prev_") ||
    // The config is evaluated through a short-lived file next to it; its creation and removal are not edits.
    /(?:^|\/)\.extkit-eval-[^/]*\.cjs$/.test(norm) ||
    // Windows also reports the folder itself ("dist") when something inside it changes. Rebuilding for that rewrites
    // the folder and reports it again, round and round.
    norm === "dist" ||
    norm === ".extension" ||
    norm === ".extkit" ||
    norm === "node_modules" ||
    norm === ".git" ||
    norm.startsWith("dist/") ||
    norm.startsWith(".extension/") ||
    norm.startsWith(".extkit/") ||
    norm.includes("/.extkit/") ||
    norm.includes("node_modules/") ||
    norm.includes(".git/") ||
    norm.startsWith("docs/") ||
    norm.startsWith("test/") ||
    norm.startsWith("tests/") ||
    norm.startsWith("bench/") ||
    /\.(?:test|spec)\.[cm]?[tj]sx?$/.test(norm) ||
    /\.(?:md|mdx)$/i.test(norm)
  );
}

/** The failure of a rebuild as the terminal and the dashboard show it: the pass, then every file, line and column the bundler named. */
export function formatBuildErrorSummary(err: unknown): string {
  // A bundler error carries its messages in `errors`; `message` alone is only "Bundle failed".
  const raw = describeError(err);
  const passMatch = raw.match(/^([A-Za-z0-9_ .-]+?\bbuild\b[^:\n]*):/i);
  const locMatch = raw.match(/([A-Za-z0-9_./\\-]+\.[cm]?[tj]sx?:\d+(?::\d+)?)/);
  const parts: string[] = [];
  if (passMatch?.[1]) parts.push(`Pass: ${passMatch[1].trim()}`);
  if (locMatch?.[1]) parts.push(`Location: ${locMatch[1]}`);
  return parts.length > 0 ? `${parts.join(" | ")}\n\n${raw}` : raw;
}

/** One line per save: what was saved, what was rebuilt, how many passes were reused, and why the browser reloaded the way it did. */
export function formatDevSaveSummary(
  changedFile: string | undefined,
  result: BuildResult,
  change: ReturnType<typeof classifyDevChange>,
  reason?: string,
): string {
  if (!changedFile) {
    return `[extkit dev] built in ${result.durationMs}ms -> ${result.outDir}`;
  }
  const label = change.target ?? "extension";
  const skipped = new Set(result.stageTimings?.skippedPasses ?? []);
  const rebuilt = Object.keys(result.stageTimings?.passes ?? {}).filter((p) => !skipped.has(p));
  const passNote =
    rebuilt.length > 0
      ? ` · rebuilt ${rebuilt.join(", ")}${skipped.size > 0 ? ` (reused ${skipped.size})` : ""}`
      : skipped.size > 0
        ? ` · nothing rebuilt (reused ${skipped.size})`
        : "";
  const why = reason ? ` · ${change.kind.replace("-reload", "")} reload: ${reason}` : "";
  return `[extkit dev] ${label} updated · ${result.durationMs}ms · saved ${changedFile}${passNote}${why} -> ${result.outDir}`;
}

export async function startDevServer(
  rootDir = process.cwd(),
  options: DevOptions = {},
): Promise<DevServerHandle> {
  const config = await loadConfig(rootDir, {
    browser: options.browser,
    manifestVersion: options.manifestVersion,
  });
  const clients = new Set<{ send: (msg: string) => void }>();
  const timeline: DevTimelineEvent[] = [];
  const eventLogPath = getEventLogPath(config.rootDir, config.browser);
  await resetEventLog(eventLogPath);
  const recordEvent = (ev: Omit<DevTimelineEvent, "timestamp">): DevTimelineEvent => {
    const full: DevTimelineEvent = { timestamp: new Date().toISOString(), ...ev };
    timeline.push(full);
    void appendEvent(eventLogPath, full as unknown as Record<string, unknown>);
    if (timeline.length > 500) timeline.shift();
    if (full.kind === "content-injection-failed" || full.kind === "popup-error") {
      console.warn(
        `[extkit timeline] ${full.kind}${full.target ? ` (${full.target})` : ""}${full.url ? ` @ ${full.url}` : ""}${full.frame ? ` frame=${full.frame}` : ""}${full.world ? ` world=${full.world}` : ""}: ${full.error ?? "unknown error"}`,
      );
    }
    return full;
  };
  const sessionCache: BuildSessionCache = {};
  let activeOutDir = config.outDir;
  let lastBuildError: string | undefined;
  let lastBuildSummary: {
    durationMs: number;
    browser: string;
    manifestVersion: number;
    permissionSources?: Record<string, string[]> | undefined;
    pluginReport?: unknown[] | undefined;
    stageTimings?: unknown;
  } | undefined;

  const serverHost = config.dev?.server?.host ?? "127.0.0.1";
  const httpsCfg = config.dev?.server?.https;
  const tlsOption =
    httpsCfg && typeof httpsCfg === "object" && "cert" in httpsCfg && "key" in httpsCfg
      ? { cert: Bun.file(resolve(config.rootDir, httpsCfg.cert)), key: Bun.file(resolve(config.rootDir, httpsCfg.key)) }
      : undefined;
  const server = Bun.serve({
    port: options.port ?? config.dev?.server?.port ?? 0,
    hostname: serverHost,
    ...(tlsOption ? { tls: tlsOption } : {}),
    async fetch(req, srv) {
      const url = new URL(req.url);
      // Bound to this computer only: answer only to a loopback Host header, so a web page that rebinds its DNS name to
      // 127.0.0.1 cannot read the bundles (which contain the bridge token) or the build state.
      if (/^(127\.0\.0\.1|localhost|::1|\[::1\])$/i.test(serverHost) && !isLoopbackHostHeader(req.headers.get("host"))) {
        return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      const isAllowedDevOrigin = () => {
        const origin = req.headers.get("origin");
        if (!origin) return true;
        return (
          /^(chrome-extension|moz-extension|safari-web-extension):\/\//i.test(origin) ||
          /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)
        );
      };
      if (url.pathname === "/__extkit_state") {
        if (!isAllowedDevOrigin()) {
          return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        return Response.json({
          outDir: activeOutDir,
          lastBuildError,
          lastBuild: lastBuildSummary,
          events: timeline.slice(-50),
        });
      }
      if (url.pathname === "/__extkit_ui") {
        if (!isAllowedDevOrigin()) {
          return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>extkit Dev Dashboard</title>
<style>body{font-family:system-ui,sans-serif;max-width:920px;margin:24px auto;padding:0 16px;background:#0b1020;color:#e5e7eb}pre{background:#111827;padding:12px;border-radius:8px;overflow:auto;border:1px solid #1f2937}h1{font-size:20px;margin-bottom:8px}</style></head>
<body><h1>extkit Dev Dashboard</h1><p>Live build state, permission provenance, and timeline events.</p>
<pre id="state">Loading...</pre>
<script>async function refresh(){const r=await fetch('/__extkit_state');document.getElementById('state').textContent=JSON.stringify(await r.json(),null,2);}refresh();setInterval(refresh,1500);</script>
</body></html>`;
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname === "/__extkit_timeline") {
        if (!isAllowedDevOrigin()) {
          return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        return Response.json({ events: timeline });
      }
      if (url.pathname === "/__extkit_event" && req.method === "POST") {
        if (!isAllowedDevOrigin()) {
          return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        try {
          const body = (await req.json()) as Omit<DevTimelineEvent, "timestamp">;
          if (body && body.kind) recordEvent(body);
          return new Response(null, { status: 204 });
        } catch {
          return new Response("Bad Request", { status: 400 });
        }
      }
      if (url.pathname === "/__extkit_reload") {
        if (!isAllowedDevOrigin()) {
          return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        if (srv.upgrade(req)) return;
      }
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(url.pathname);
      } catch {
        return new Response("Bad Request", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      const outRoot = resolve(activeOutDir);
      let defaultPreviewPage = "popup.html";
      if (decodedPath === "/") {
        const manifestFile = Bun.file(join(outRoot, "manifest.json"));
        if (await manifestFile.exists()) {
          try {
            const mf = (await manifestFile.json()) as {
              action?: { default_popup?: string };
              browser_action?: { default_popup?: string };
              options_ui?: { page?: string };
              options_page?: string;
              side_panel?: { default_path?: string };
            };
            const candidate =
              mf.action?.default_popup ??
              mf.browser_action?.default_popup ??
              mf.options_ui?.page ??
              mf.options_page ??
              mf.side_panel?.default_path;
            if (typeof candidate === "string" && candidate.trim()) {
              defaultPreviewPage = candidate.replace(/^\/+/, "");
            }
          } catch { /* ignore */ }
        }
      }
      const rel = decodedPath === "/" ? defaultPreviewPage : decodedPath.replace(/^\/+/, "");
      const filePath = resolve(outRoot, rel);
      if (filePath !== outRoot && !filePath.startsWith(outRoot + sep)) {
        return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      if (lastBuildError && (rel.endsWith(".html") || url.pathname === "/")) {
        const escaped = lastBuildError
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
        return new Response(
          `<!doctype html><html><head><meta charset="utf-8"><title>extkit dev - Build Error</title><style>body{margin:0;padding:24px;background:#0f172a;color:#f8fafc;font-family:ui-monospace,monospace}h1{color:#f87171;font-size:18px;margin:0 0 12px}pre{background:#1e293b;padding:16px;border-radius:8px;overflow:auto;white-space:pre-wrap;border:1px solid #ef4444}</style></head><body><h1>extkit dev build error</h1><pre>${escaped}</pre></body></html>`,
          { status: 500, headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      if (existsSync(filePath) && statSync(filePath).isFile()) {
        // The check above is on the path as written; a link inside the build folder can point out of it, so the real path is checked too.
        if (!isInsideFolder(outRoot, filePath)) return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
        return new Response(Bun.file(filePath));
      }
      const body = lastBuildError
        ? `extkit dev build error:\n\n${lastBuildError}`
        : `Not found: /${rel}`;
      return new Response(body, { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    },
    websocket: {
      open(ws) {
        clients.add(ws);
      },
      close(ws) {
        clients.delete(ws);
      },
      message(_ws, raw) {
        try {
          const msg = JSON.parse(String(raw)) as { type?: string; event?: Omit<DevTimelineEvent, "timestamp"> };
          if (msg?.type === "event" && msg.event?.kind) {
            recordEvent(msg.event);
          }
        } catch { /* ignore */ }
      },
    },
  });

  const port = server.port ?? 0;

  let buildChain = Promise.resolve();
  /** The manifest the last build wrote, to tell whether this save changed it. */
  let lastManifestText: string | undefined;
  let stopped = false;

  let pendingChecks: Promise<unknown> = Promise.resolve();

  // False until one build has finished: a failure before that has no "last good build" to fall back on.
  let hasGoodBuild = false;
  const rebuild = (changed?: string | string[]) => {
    const changedList = Array.isArray(changed) ? changed : changed ? [changed] : [];
    const primaryChanged = changedList.length === 1 ? changedList[0] : undefined;
    const run = buildChain.then(async () => {
      if (stopped) return;
      // The last save's checks read the output folder, which this build is about to replace.
      await pendingChecks;
      try {
        const result = await buildExtension(rootDir, {
          browser: options.browser,
          manifestVersion: options.manifestVersion,
          deferChecks: true,
          devReloadPort: port,
          devControlUrl: controlBridge?.session.wsUrl,
          devControlToken: controlBridge?.session.token,
          sessionCache,
          // In a project with apps the build reads the staged copy of a file, so that is the path its caches know.
          changedFiles: changedList.length > 0 ? (config.app ? mapChangedToStage(rootDir, config.app, changedList) : changedList) : undefined,
        });
        if (result.checksDone) pendingChecks = result.checksDone;
        activeOutDir = result.outDir;
        hasGoodBuild = true;
        lastBuildError = undefined;
        lastBuildSummary = {
          durationMs: result.durationMs,
          browser: result.browser,
          manifestVersion: config.manifestVersion,
          permissionSources: result.permissionSources,
          pluginReport: result.pluginReport,
          stageTimings: result.stageTimings,
        };
        const skippedNow = new Set(result.stageTimings?.skippedPasses ?? []);
        const manifestText = await Bun.file(result.manifestPath).text().catch(() => "");
        const manifestChanged = lastManifestText !== undefined && manifestText !== lastManifestText;
        lastManifestText = manifestText;
        const plan = planDevReload({
          changed: changedList,
          ranPasses: Object.keys(result.stageTimings?.passes ?? {}).filter((p) => !skippedNow.has(p)),
          affectedPasses: result.stageTimings?.affectedPasses ?? [],
          manifestChanged,
          batchedContent: result.entrypoints.filter((e) => e.kind === "content" && e.registration !== "runtime").map((e) => e.name),
        });
        const change = plan;
        console.log(formatDevSaveSummary(changedList.length > 0 ? (primaryChanged ?? changedList.join(", ")) : undefined, result, change, changedList.length > 0 ? plan.reason : undefined));
        recordEvent({
          kind: "build",
          target: change.target ?? "all",
          durationMs: result.durationMs,
        });
        let payload: string;
        if (change.kind === "css-swap") {
          payload = JSON.stringify({ type: "css-swap", target: change.target });
        } else if (change.kind === "content-script-reload") {
          const entryName = primaryChanged?.replaceAll("\\", "/").match(/([^/]+)\.content(?:\.|\/)/)?.[1];
          const allContent = result.entrypoints.filter(
            (e) => e.kind === "content" && e.registration !== "runtime",
          );
          const names = plan.contentNames && plan.contentNames.length > 0 ? new Set(plan.contentNames) : undefined;
          const matched = names
            ? allContent.filter((e) => names.has(e.name))
            : entryName
              ? allContent.filter((e) => e.name === entryName)
              : allContent;
          const scripts = (matched.length > 0 ? matched : allContent).map((s) => ({
            file: `content-scripts/${s.name}.js`,
            matches: s.matches ?? ["<all_urls>"],
            ...(s.excludeMatches?.length ? { excludeMatches: s.excludeMatches } : {}),
            allFrames: Boolean(s.allFrames),
            world: s.world ?? "ISOLATED",
          }));
          payload =
            scripts.length > 0
              ? JSON.stringify({
                  type: "content-hmr",
                  target: "content",
                  scripts,
                  // Firefox keeps its own copy of the manifest's content scripts too, and extkit has no DevTools line to it.
                  ...(config.browser === "firefox" ? { reloadAfter: true } : {}),
                })
              : JSON.stringify({ type: "reload", target: "content" });
        } else {
          payload = change.target
            ? JSON.stringify({ type: "reload", target: change.target })
            : "reload";
        }
        // When extkit launched this Chrome it reloads the extension itself over DevTools. The extension reloading itself
        // (chrome.runtime.reload() in its worker) leaves it switched off in Chrome 159, and nothing brings it back.
        const chromeDebugPort = browserFamily(config.browser) === "chromium" ? browserProc?.debugPort : undefined;
        let reloadOverDevTools = false;
        // A dev build for Chromium registers its content scripts at run time (see `dynamicContentScripts`), so the worker
        // updates the browser's copy itself and the extension, with its open pages, is left alone.
        const registrations = await Bun.file(join(activeOutDir, DEV_CONTENT_REGISTRATIONS_FILE)).json().catch(() => undefined);
        const registersAtRunTime = Array.isArray(registrations) && payload.includes('"content-hmr"') && clients.size > 0;
        if (registersAtRunTime) payload = JSON.stringify({ ...JSON.parse(payload), registrations, reloadAfter: undefined });
        if (chromeDebugPort) {
          if (payload.includes('"content-hmr"')) {
            // Open tabs get the new script from the worker; Chrome's own copy of it must go too, or a refresh brings the old code back.
            reloadOverDevTools = !registersAtRunTime;
          } else if (reloadsWholeExtension(payload)) {
            payload = JSON.stringify({ type: "reload", ...(change.target ? { target: change.target } : {}), external: true });
            reloadOverDevTools = true;
          }
        }
        const injectionEvents = () => timeline.filter((e) => e.kind === "content-injection" || e.kind === "content-injection-failed" || e.kind === "content-injection-skipped").length;
        const injectionsBefore = injectionEvents();
        const heardBy = clients.size;
        for (const client of clients) {
          client.send(payload);
        }
        // With nobody connected (the extension's worker was stopped, or has not started yet) nothing injects the new content
        // script into the open tabs. When extkit reloads the extension itself it then reloads the web pages, which pick the
        // new script up from the browser; otherwise it says the tabs need a refresh.
        const nobodyHeard = clients.size === 0 && payload.includes('"content-hmr"');
        const reloadPagesAfter = nobodyHeard && reloadOverDevTools && Boolean(chromeDebugPort);
        if (nobodyHeard) {
          console.warn(
            reloadPagesAfter
              ? "[extkit dev] The extension is not connected to the dev server, so the open web pages are being reloaded to run the new content script."
              : "[extkit dev] The extension is not connected to the dev server, so open tabs were not updated. Refresh them to run the new content script.",
          );
          recordEvent({ kind: "content-injection-failed", target: "content", error: "the extension is not connected to the dev server" });
        }
        recordEvent({ kind: "reload", target: change.target ?? "all" });
        if (reloadOverDevTools && chromeDebugPort) {
          // The reload stops the worker, so it waits for the worker's injections to finish; every other reload starts at once
          // (the worker ignores an external reload, so nothing races it).
          const afterInjections = payload.includes('"content-hmr"') && heardBy > 0;
          void (async () => {
            if (afterInjections) await waitForInjections(injectionEvents, injectionsBefore);
            const loaded = await refreshUnpackedExtension(chromeDebugPort, resolve(activeOutDir), 0);
            if (loaded && reloadPagesAfter) await reloadWebPages(chromeDebugPort);
          })();
        }
      } catch (err) {
        lastBuildError = formatBuildErrorSummary(err);
        recordEvent({ kind: "build-failed", error: lastBuildError.slice(0, 2000) });
        console.error(
          (hasGoodBuild
            ? "[extkit dev] rebuild error (serving last good build):\n"
            : "[extkit dev] the first build failed, so there is nothing to serve yet. Fix the error and save a file:\n") + lastBuildError,
        );
      }
    });
    buildChain = run.catch(() => {});
    return run;
  };

  const scheme = tlsOption || httpsCfg === true ? "https" : "http";
  const origin = config.dev?.server?.origin ?? `${scheme}://${serverHost}:${port}`;
  const sendReloadMsg = (type: string, extra: Record<string, unknown> = {}) => {
    const payload = JSON.stringify({ type, ...extra });
    for (const client of clients) client.send(payload);
  };
  // eslint-disable-next-line prefer-const
  let controlBridge: ControlBridgeHandle | undefined;
  // eslint-disable-next-line prefer-const
  let browserProc: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  // Chrome stops an idle extension service worker after about 30 seconds, and the reload socket lives in it: once it
  // is gone a save reaches nobody and the extension keeps its old code. A message on an open socket counts as activity
  // and keeps the worker alive, so say something to every client well within that time.
  const keepAlive = setInterval(() => {
    for (const client of clients) {
      try {
        client.send(JSON.stringify({ type: "keepalive" }));
      } catch { /* a closed socket leaves the set on its own */ }
    }
  }, DEV_KEEPALIVE_MS);
  keepAlive.unref?.();
  // Returns a promise so a caller that is about to exit can wait for the session file to be removed.
  const stopServer = async (): Promise<void> => {
    clearInterval(keepAlive);
    stopped = true;
    clearTimeout(debounceTimer);
    watcher?.close();
    browserProc?.kill();
    server.stop(true);
    const bridgeStopped = controlBridge?.stop();
    void config.hooks["server:closed"]?.(extkitCtx);
    await bridgeStopped;
    // Awaited: a caller that is about to exit waits for this, and a file left behind would say the session is still there.
    await removeReadyFile(config.rootDir, config.browser);
  };
  const extkitCtx: import("../types").ExtkitContext = {
    config,
    logger: {
      info: (...args: unknown[]) => console.log("[extkit]", ...args),
      warn: (...args: unknown[]) => console.warn("[extkit]", ...args),
      error: (...args: unknown[]) => console.error("[extkit]", ...args),
      debug: (...args: unknown[]) => {
        if (process.env.DEBUG || process.env.EXTKIT_DEBUG) console.debug("[extkit]", ...args);
      },
    },
    reloadExtension: () => sendReloadMsg("extension-reload"),
    reloadPage: (targetPath) => sendReloadMsg("html-reload", targetPath ? { target: targetPath } : {}),
    reloadContentScript: (payload) =>
      sendReloadMsg("content-script-reload", payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {}),
    server: { port, host: serverHost, origin, stop: stopServer },
  };
  await config.hooks["server:created"]?.(extkitCtx);

  controlBridge = await startControlBridge({
    rootDir: config.rootDir,
    browser: config.browser,
    outDir: activeOutDir,
    onCommand: async (action, payload) => {
      if (action === "reload") {
        sendReloadMsg("extension-reload");
        controlBridge?.broadcastCommand("reload", payload);
        return { reloaded: true };
      }
      if (action === "open" || action === "navigate") {
        const targetUrl = String(payload?.url ?? "");
        const family = browserFamily(config.browser);
        if (targetUrl && browserProc?.debugPort && family) {
          return await navigateBrowserTab(family, browserProc.debugPort, targetUrl);
        }
        controlBridge?.broadcastCommand(action, payload);
        return { dispatched: true, url: targetUrl };
      }
      if (action === "eval") {
        const expression = String(payload?.expression ?? "");
        const family = browserFamily(config.browser);
        if (expression && browserProc?.debugPort && family) {
          return await evalInBrowserTab(family, browserProc.debugPort, expression);
        }
        controlBridge?.broadcastCommand("eval", payload);
        return { dispatched: true };
      }
      if (action === "act" || action === "storage") {
        // The runtime client injected into the background bundle answers these.
        return undefined;
      }
      controlBridge?.broadcastCommand(action, payload);
      return { dispatched: true, action };
    },
  });
  await rebuild();
  console.log(`[extkit dev] preview server: ${origin}/`);
  await config.hooks["server:started"]?.(extkitCtx);

  if (options.device) {
    const devInstall = await installOnDevice({
      target: config.browser,
      outDir: activeOutDir,
      devPort: port,
      deviceId: typeof options.device === "string" ? options.device : undefined,
    });
    if (devInstall.ok) {
      console.log(`[extkit dev] ${devInstall.message}`);
    } else {
      console.warn(`[extkit dev] Device deploy warning: ${devInstall.message}`);
    }
  }

  // eslint-disable-next-line prefer-const
  let watcher: ReturnType<typeof watch> | undefined;
  browserProc =
    options.open && !options.device
      ? await launchExtensionBrowser(config.rootDir, activeOutDir, config.browser, port, {
          webExt: config.webExt,
          companionExtensions: config.companionExtensions,
          binary: browserFamily(config.browser) === "gecko" ? options.geckoBinary : options.chromiumBinary,
        })
      : undefined;

  if (browserProc?.debugPort && browserFamily(config.browser) === "chromium") {
    const debugUrl = `http://127.0.0.1:${browserProc.debugPort}`;
    await controlBridge?.setDebugUrl(debugUrl);
    console.log(`[extkit dev] DevTools endpoint: ${debugUrl} (a browser MCP server can attach with --browserUrl)`);
  }

  let openedUrl: string | undefined;
  if (typeof options.open === "string" && options.open.trim()) {
    const pageTarget = options.open.trim();
    try {
      if (/^https?:\/\//i.test(pageTarget)) {
        // `--open https://example.com`: open that page in the browser extkit started.
        openedUrl = pageTarget;
        const family = browserFamily(config.browser);
        if (browserProc?.debugPort && family) await navigateBrowserTab(family, browserProc.debugPort, pageTarget);
      } else openedUrl = browserProc?.extensionId
        ? resolveExtensionPageUrl(
            pageTarget,
            config.browser,
            browserProc.extensionId,
            browserProc.profileDir,
            activeOutDir,
            browserProc.extensionUuid,
          )
        : `http://127.0.0.1:${port}/${pageTarget.replace(/^\/+/, "")}.html`;
      if (!/^https?:\/\//i.test(pageTarget) && browserProc?.debugPort && browserFamily(config.browser) === "chromium") {
        const verRes = await fetch(`http://127.0.0.1:${browserProc.debugPort}/json/version`);
        const verJson = (await verRes.json()) as { webSocketDebuggerUrl?: string };
        if (verJson.webSocketDebuggerUrl) {
          const client = await WebDriverBiDiClient.connect(verJson.webSocketDebuggerUrl, 3000);
          await client.send("Target.createTarget", { url: openedUrl });
          client.close();
        }
      }
      console.log(
        `[extkit dev] opened ${openedUrl}${browserProc?.extensionId ? ` (extension loaded: ${browserProc.extensionId})` : ""}`,
      );
    } catch (err) {
      console.warn(`[extkit dev] Failed to open "${pageTarget}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // The first build is done and the browser (if one was asked for) is up: tell whoever waits for `extkit wait`.
  await writeReadyFile(config.rootDir, {
    browser: config.browser,
    port,
    origin,
    outDir: activeOutDir,
    browserPid: browserProc?.pid,
    extensionId: browserProc?.extensionId,
    debugPort: browserProc?.debugPort,
    openedUrl,
  });

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingChangedFiles = new Set<string>();
  const isRealEdit = createChangeFilter();

  watcher = watch(config.rootDir, { recursive: true }, (event, filename) => {
    if (!filename) return;
    const normalized = filename.replaceAll("\\", "/");
    const absOut = resolve(activeOutDir);
    if (
      shouldIgnoreDevFile(normalized) ||
      resolve(config.rootDir, normalized).startsWith(absOut)
    ) {
      return;
    }
    if (!isRealEdit(resolve(config.rootDir, normalized), event)) return;
    pendingChangedFiles.add(normalized);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const batch = [...pendingChangedFiles];
      pendingChangedFiles.clear();
      void rebuild(batch);
    }, DEV_DEBOUNCE_MS);
  });

  return {
    port,
    outDir: config.outDir,
    browserPid: browserProc?.pid,
    extensionId: browserProc?.extensionId,
    openedUrl,
    controlBridge,
    getTimeline: () => [...timeline],
    recordEvent,
    rebuild,
    stop: stopServer,
  };
}

/** Whether the real path of a file (links followed) is the folder's own or under it. */
export function isInsideFolder(folder: string, file: string): boolean {
  try {
    const root = realpathSync(folder);
    const real = realpathSync(file);
    return real === root || real.startsWith(root + sep);
  } catch {
    return false;
  }
}

/** `127.0.0.1`, `localhost` or `[::1]`, with or without a port. A missing Host header (HTTP/1.0) is let through. */
export function isLoopbackHostHeader(host: string | null): boolean {
  if (host === null) return true;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host.trim());
}
