import { existsSync, statSync, watch } from "node:fs";
import { join, resolve, sep } from "node:path";
import { WebDriverBiDiClient } from "./bidi";
import { launchExtensionBrowser } from "./browser";
import { buildExtension, type BuildOptions, type BuildSessionCache } from "./build";
import { loadConfig } from "./config";
import { startControlBridge, type ControlBridgeHandle } from "./control-bridge";
import { installOnDevice } from "./devices";
import { resolveExtensionPageUrl } from "./test-runner";
import type { BuildResult } from "./types";

export interface DevOptions extends BuildOptions {
  open?: boolean | string;
  port?: number;
  device?: boolean | string;
}

export interface DevTimelineEvent {
  timestamp: string;
  kind: "build" | "reload" | "sw-startup" | "popup-error" | "content-injection" | "content-injection-failed";
  target?: string;
  url?: string;
  frame?: string;
  world?: string;
  error?: string;
  durationMs?: number;
}

export interface DevServerHandle {
  port: number;
  outDir: string;
  browserPid?: number;
  extensionId?: string;
  openedUrl?: string;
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
  target?: string;
}

export function classifyDevChange(changedFile?: string): DevModeChange {
  if (!changedFile) return { kind: "extension-reload" };
  const norm = changedFile.replaceAll("\\", "/");
  if (norm.includes(".content.") || norm.includes("/content/") || norm.includes(".content/")) {
    return { kind: "content-script-reload", target: "content" };
  }
  const isCss = /\.(css|scss|less|pcss)$/.test(norm);
  for (const kind of ["popup", "options", "sidepanel", "newtab", "devtools", "sandbox", "offscreen"]) {
    if (norm.includes(`entrypoints/${kind}`) || norm.includes(`/${kind}.`)) {
      return { kind: isCss ? "css-swap" : "html-reload", target: kind };
    }
  }
  if (isCss) return { kind: "css-swap" };
  return { kind: "extension-reload", target: norm.includes("background") ? "background" : undefined };
}

export function shouldIgnoreDevFile(normalizedPath: string): boolean {
  const norm = normalizedPath.replaceAll("\\", "/");
  return (
    norm.includes(".__bunext_stage_") ||
    norm.includes(".__bunext_prev_") ||
    norm.startsWith("dist/") ||
    norm.startsWith(".bunext/") ||
    norm.includes("/.bunext/") ||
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

function formatBuildErrorSummary(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const passMatch = raw.match(/^([A-Za-z0-9_ .-]+?\bbuild\b[^:\n]*):/i);
  const locMatch = raw.match(/([A-Za-z0-9_./\\-]+\.[cm]?[tj]sx?:\d+(?::\d+)?)/);
  const parts: string[] = [];
  if (passMatch?.[1]) parts.push(`Pass: ${passMatch[1].trim()}`);
  if (locMatch?.[1]) parts.push(`Location: ${locMatch[1]}`);
  return parts.length > 0 ? `${parts.join(" | ")}\n\n${raw}` : raw;
}

function formatDevSaveSummary(
  changedFile: string | undefined,
  result: BuildResult,
  change: ReturnType<typeof classifyDevChange>,
): string {
  if (!changedFile) {
    return `[extkit dev] built in ${result.durationMs}ms -> ${result.outDir}`;
  }
  const label = change.target ?? "extension";
  const skipped = result.stageTimings?.skippedPasses ?? [];
  const skipNote =
    skipped.length > 0
      ? ` · skipped ${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? ` (+${skipped.length - 3})` : ""}`
      : "";
  return `[extkit dev] ${label} updated · ${result.durationMs}ms${skipNote} -> ${result.outDir}`;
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
  const recordEvent = (ev: Omit<DevTimelineEvent, "timestamp">): DevTimelineEvent => {
    const full: DevTimelineEvent = { timestamp: new Date().toISOString(), ...ev };
    timeline.push(full);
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
    permissionSources?: Record<string, string[]>;
    pluginReport?: unknown[];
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
      if (url.pathname === "/__bunext_state") {
        return Response.json({
          outDir: activeOutDir,
          lastBuildError,
          lastBuild: lastBuildSummary,
          events: timeline.slice(-50),
        });
      }
      if (url.pathname === "/__bunext_ui") {
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>extkit Dev Dashboard</title>
<style>body{font-family:system-ui,sans-serif;max-width:920px;margin:24px auto;padding:0 16px;background:#0b1020;color:#e5e7eb}pre{background:#111827;padding:12px;border-radius:8px;overflow:auto;border:1px solid #1f2937}h1{font-size:20px;margin-bottom:8px}</style></head>
<body><h1>extkit Dev Dashboard</h1><p>Live build state, permission provenance, and timeline events.</p>
<pre id="state">Loading...</pre>
<script>async function refresh(){const r=await fetch('/__bunext_state');document.getElementById('state').textContent=JSON.stringify(await r.json(),null,2);}refresh();setInterval(refresh,1500);</script>
</body></html>`;
        return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname === "/__bunext_timeline") {
        return Response.json({ events: timeline });
      }
      if (url.pathname === "/__bunext_event" && req.method === "POST") {
        try {
          const body = (await req.json()) as Omit<DevTimelineEvent, "timestamp">;
          if (body && body.kind) recordEvent(body);
          return new Response(null, { status: 204 });
        } catch {
          return new Response("Bad Request", { status: 400 });
        }
      }
      if (url.pathname === "/__bunext_reload") {
        const origin = req.headers.get("origin");
        if (origin) {
          const allowedOrigin =
            /^(chrome-extension|moz-extension|safari-web-extension):\/\//i.test(origin) ||
            /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
          if (!allowedOrigin) {
            return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
          }
        }
        if (srv.upgrade(req)) return;
      }
      let decodedPath = url.pathname;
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
          } catch {}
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
          `<!doctype html><html><head><meta charset="utf-8"><title>extkit dev — Build Error</title><style>body{margin:0;padding:24px;background:#0f172a;color:#f8fafc;font-family:ui-monospace,monospace}h1{color:#f87171;font-size:18px;margin:0 0 12px}pre{background:#1e293b;padding:16px;border-radius:8px;overflow:auto;white-space:pre-wrap;border:1px solid #ef4444}</style></head><body><h1>extkit dev build error</h1><pre>${escaped}</pre></body></html>`,
          { status: 500, headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      if (existsSync(filePath) && statSync(filePath).isFile()) {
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
        } catch {}
      },
    },
  });

  const port = server.port ?? 0;

  let buildChain = Promise.resolve();
  let stopped = false;

  const rebuild = (changed?: string | string[]) => {
    const changedList = Array.isArray(changed) ? changed : changed ? [changed] : [];
    const primaryChanged = changedList.length === 1 ? changedList[0] : undefined;
    const run = buildChain.then(async () => {
      if (stopped) return;
      try {
        const result = await buildExtension(rootDir, {
          browser: options.browser,
          manifestVersion: options.manifestVersion,
          devReloadPort: port,
          devControlUrl: controlBridge?.session.wsUrl,
          sessionCache,
          changedFiles: changedList.length > 0 ? changedList : undefined,
        });
        activeOutDir = result.outDir;
        lastBuildError = undefined;
        lastBuildSummary = {
          durationMs: result.durationMs,
          browser: result.browser,
          manifestVersion: config.manifestVersion,
          permissionSources: result.permissionSources,
          pluginReport: result.pluginReport,
          stageTimings: result.stageTimings,
        };
        const change =
          changedList.length > 1
            ? { kind: "extension-reload" as const, target: "all" }
            : classifyDevChange(primaryChanged);
        console.log(formatDevSaveSummary(changedList.length > 0 ? (primaryChanged ?? changedList.join(", ")) : undefined, result, change));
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
          const matched = entryName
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
              ? JSON.stringify({ type: "content-hmr", target: "content", scripts })
              : JSON.stringify({ type: "reload", target: "content" });
        } else {
          payload = change.target
            ? JSON.stringify({ type: "reload", target: change.target })
            : "reload";
        }
        for (const client of clients) {
          client.send(payload);
        }
        recordEvent({ kind: "reload", target: change.target ?? "all" });
      } catch (err) {
        lastBuildError = formatBuildErrorSummary(err);
        console.error("[extkit dev] rebuild error (serving last good build):\n" + lastBuildError);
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
  let controlBridge: ControlBridgeHandle | undefined;
  let browserProc: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  const stopServer = () => {
    stopped = true;
    clearTimeout(debounceTimer);
    watcher?.close();
    browserProc?.kill();
    server.stop(true);
    void controlBridge?.stop();
    void config.hooks["server:closed"]?.(extkitCtx);
  };
  const extkitCtx: import("./types").ExtkitContext = {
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
        if (targetUrl && browserProc?.debugPort) {
          const bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${browserProc.debugPort}/session`);
          try {
            const tree = (await bidi.send("browsingContext.getTree", {})) as any;
            const id = tree?.contexts?.[0]?.context;
            if (id) await bidi.send("browsingContext.navigate", { context: id, url: targetUrl, wait: "interactive" });
            return { navigated: true, url: targetUrl };
          } finally {
            bidi.close();
          }
        }
        controlBridge?.broadcastCommand(action, payload);
        return { dispatched: true, url: targetUrl };
      }
      if (action === "eval") {
        const expression = String(payload?.expression ?? "");
        if (expression && browserProc?.debugPort) {
          const bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${browserProc.debugPort}/session`);
          try {
            const tree = (await bidi.send("browsingContext.getTree", {})) as any;
            const id = tree?.contexts?.[0]?.context;
            if (id) {
              return await bidi.send("script.evaluate", {
                expression,
                target: { context: id },
                awaitPromise: true,
              });
            }
          } finally {
            bidi.close();
          }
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

  let watcher: ReturnType<typeof watch> | undefined;
  browserProc =
    options.open && !options.device
      ? await launchExtensionBrowser(config.rootDir, activeOutDir, config.browser, port, {
          webExt: config.webExt,
          companionExtensions: config.companionExtensions,
        })
      : undefined;

  let openedUrl: string | undefined;
  if (typeof options.open === "string" && options.open.trim()) {
    const pageTarget = options.open.trim();
    try {
      openedUrl = browserProc?.extensionId
        ? resolveExtensionPageUrl(
            pageTarget,
            config.browser,
            browserProc.extensionId,
            browserProc.profileDir,
            activeOutDir,
          )
        : `http://127.0.0.1:${port}/${pageTarget.replace(/^\/+/, "")}.html`;
      if (browserProc?.debugPort && config.browser === "chrome") {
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

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingChangedFiles = new Set<string>();

  watcher = watch(config.rootDir, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const normalized = filename.replaceAll("\\", "/");
    const absOut = resolve(activeOutDir);
    if (
      shouldIgnoreDevFile(normalized) ||
      resolve(config.rootDir, normalized).startsWith(absOut)
    ) {
      return;
    }
    pendingChangedFiles.add(normalized);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const batch = [...pendingChangedFiles];
      pendingChangedFiles.clear();
      void rebuild(batch);
    }, 60);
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
