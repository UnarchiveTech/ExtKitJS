import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ServerWebSocket } from "bun";

export type ControlAction =
  | "status"
  | "ping"
  | "reload"
  | "navigate"
  | "eval"
  | "open"
  | "act"
  | "storage"
  | "logs"
  | "logs:clear";

export interface ControlLogEntry {
  id: number;
  ts: string;
  level: "log" | "info" | "warn" | "error" | "debug";
  context: string;
  url?: string;
  tabId?: number;
  text: string;
}

export interface ControlLogQuery {
  level?: ControlLogEntry["level"];
  context?: string;
  url?: string;
  limit?: number;
}

export class LogRingBuffer {
  private readonly max: number;
  private entries: ControlLogEntry[] = [];
  private seq = 1;

  constructor(max = 500) {
    this.max = Math.max(1, max);
  }

  push(entry: Omit<ControlLogEntry, "id" | "ts"> & { ts?: string }): ControlLogEntry {
    const full: ControlLogEntry = {
      id: this.seq++,
      ts: entry.ts ?? new Date().toISOString(),
      level: entry.level,
      context: entry.context,
      ...(entry.url ? { url: entry.url } : {}),
      ...(entry.tabId !== undefined ? { tabId: entry.tabId } : {}),
      text: entry.text,
    };
    this.entries.push(full);
    if (this.entries.length > this.max) {
      this.entries.splice(0, this.entries.length - this.max);
    }
    return full;
  }

  query(q: ControlLogQuery = {}): ControlLogEntry[] {
    let out = this.entries;
    if (q.level) out = out.filter((e) => e.level === q.level);
    if (q.context) out = out.filter((e) => e.context === q.context);
    if (q.url) out = out.filter((e) => e.url?.includes(q.url!));
    if (q.limit && q.limit > 0) out = out.slice(-q.limit);
    return [...out];
  }

  clear(): void {
    this.entries = [];
  }

  size(): number {
    return this.entries.length;
  }
}

export interface ControlSessionInfo {
  pid: number;
  port: number;
  wsUrl: string;
  httpUrl: string;
  token: string;
  rootDir: string;
  browser?: string | undefined;
  outDir?: string;
  /** Chromium's DevTools endpoint (`http://127.0.0.1:<port>`) once the dev browser is up, for a browser MCP server's `--browserUrl`. */
  debugUrl?: string;
  startedAt: string;
}

export interface ControlBridgeOptions {
  rootDir: string;
  port?: number | undefined;
  browser?: string | undefined;
  outDir?: string;
  maxLogs?: number;
  onCommand?: (action: ControlAction, payload?: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface ControlBridgeHandle {
  session: ControlSessionInfo;
  logs: LogRingBuffer;
  pushLog: (entry: Omit<ControlLogEntry, "id" | "ts"> & { ts?: string }) => ControlLogEntry;
  broadcastCommand: (action: ControlAction, payload?: Record<string, unknown>) => void;
  /** Send a command to the first connected client and await its `rpc:result`. */
  requestCommand: (
    action: ControlAction,
    payload?: Record<string, unknown>,
    timeoutMs?: number,
  ) => Promise<unknown>;
  /** Number of WebSocket clients currently attached to the bridge. */
  clientCount: () => number;
  /** Records the dev browser's DevTools endpoint in the session file(s). */
  setDebugUrl: (url: string) => Promise<void>;
  stop: () => Promise<void>;
}

/** Constant-time string comparison (avoids leaking token prefix via timing). */
export function safeTokenEqual(a: string | null | undefined, b: string): boolean {
  if (typeof a !== "string") return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Rejects DNS-rebinding: the Host header must be a loopback name on the bridge port.
 */
export function isAllowedBridgeHost(host: string | null, port: number): boolean {
  if (!host) return false;
  return new RegExp(`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}$`, "i").test(host);
}

/**
 * Browser-originated requests may only come from extension pages or loopback pages.
 * Requests without an Origin (CLI, curl) are allowed because they still need the token.
 */
export function isAllowedBridgeOrigin(origin: string | null): boolean {
  if (!origin) return true;
  return (
    /^(chrome-extension|moz-extension|safari-web-extension):\/\//i.test(origin) ||
    /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(origin)
  );
}

/**
 * Writes a file, trying again when the system says it is busy. On Windows a file that was just deleted stays "pending
 * delete" until its last handle closes, so writing it again right away fails with EPERM. That happens when one dev
 * session is stopped (its stop deletes the session file in the background) and the next starts in the same project.
 */
export async function writeFileRetrying(
  path: string,
  text: string,
  // The session file holds the bridge token: it is created readable by the owner only, not made so afterwards.
  write: (path: string, text: string) => Promise<unknown> = (p, t) => writeFile(p, t, { mode: 0o600 }),
  attempts = 6,
  delayMs = 50,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await write(path, text);
      return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      const busy = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!busy || attempt >= attempts) throw err;
      await Bun.sleep(delayMs * attempt);
    }
  }
}

/**
 * The session file of a dev session. Without `browser` it is the one the most recently started session wrote;
 * with it, the one `extkit dev` wrote for that browser, so `dev -b chrome,firefox` can be told apart.
 */
export function getControlSessionPath(rootDir: string, browser?: string): string {
  // The name goes into a file path: letters, digits, dot, dash and underscore only, so it cannot climb out of .extkit.
  if (browser !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(browser)) throw new Error(`Invalid browser name "${browser}".`);
  return join(resolve(rootDir), ".extkit", browser ? `control-session-${browser}.json` : "control-session.json");
}

export async function readControlSession(rootDir: string, browser?: string): Promise<ControlSessionInfo | undefined> {
  const path = getControlSessionPath(rootDir, browser);
  if (!existsSync(path)) return undefined;
  try {
    const session = JSON.parse(await Bun.file(path).text()) as ControlSessionInfo;
    // The file lives in the project, so a hostile project could write any address into it. Only talk to this machine.
    if (!isLoopbackUrl(session.httpUrl, ["http:"]) || !isLoopbackUrl(session.wsUrl, ["ws:"])) return undefined;
    if (typeof session.token !== "string" || !session.token) return undefined;
    return session;
  } catch {
    return undefined;
  }
}

/** True for `http://127.0.0.1:…`, `localhost` or `[::1]` (with the given schemes) and nothing else. */
export function isLoopbackUrl(value: unknown, protocols: readonly string[]): boolean {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return protocols.includes(u.protocol) && !u.username && !u.password && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Browsers that have a dev session file in this project (sorted). */
export async function listControlSessionBrowsers(rootDir: string): Promise<string[]> {
  const dir = join(resolve(rootDir), ".extkit");
  if (!existsSync(dir)) return [];
  const names = await readdir(dir).catch(() => [] as string[]);
  return names
    .map((n) => /^control-session-(.+)\.json$/.exec(n)?.[1])
    .filter((b): b is string => Boolean(b))
    .sort();
}

/**
 * Starts a token-authenticated loopback HTTP + WebSocket control bridge for a running
 * `extkit dev` session, writing `.extkit/control-session.json`.
 */
/** Per-socket state: a connection must send the token as its first frame before it counts as authenticated. */
interface WsData {
  authed: boolean;
  authTimer?: ReturnType<typeof setTimeout>;
}

export async function startControlBridge(options: ControlBridgeOptions): Promise<ControlBridgeHandle> {
  const absRoot = resolve(options.rootDir);
  const token = crypto.randomUUID().replaceAll("-", "");
  const logs = new LogRingBuffer(options.maxLogs ?? 500);
  const wsClients = new Set<ServerWebSocket<WsData>>();
  const pendingRpc = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  const requestFromClient = (
    action: ControlAction,
    payload: Record<string, unknown> = {},
    timeoutMs = 5000,
  ): Promise<unknown> => {
    const firstWs = wsClients.values().next().value;
    if (!firstWs) {
      return Promise.reject(new Error("No control client is connected to the bridge"));
    }
    const id = crypto.randomUUID();
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        rejectCmd(new Error(`Control command "${action}" timed out`));
      }, timeoutMs);
      pendingRpc.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolveCmd(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rejectCmd(e);
        },
      });
      firstWs.send(JSON.stringify({ type: "command", id, action, payload }));
    });
  };

  const server = Bun.serve<{ authed: boolean; authTimer?: ReturnType<typeof setTimeout> }>({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    fetch: async (req, srv) => {
      const url = new URL(req.url);
      if (!isAllowedBridgeHost(req.headers.get("host"), server.port!)) {
        return new Response("Forbidden", { status: 403 });
      }
      if (!isAllowedBridgeOrigin(req.headers.get("origin"))) {
        return new Response("Forbidden", { status: 403 });
      }
      if (url.pathname === "/ws") {
        // The token is NOT accepted in the URL (it would leak into logs). Clients must send
        // `{ type: "auth", token }` as their first frame; see `message()` below.
        if (srv.upgrade(req, { data: { authed: false } })) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (url.pathname === "/control" && req.method === "POST") {
        const auth = req.headers.get("authorization");
        if (!safeTokenEqual(auth, `Bearer ${token}`)) {
          return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
        }
        const parsedBody: unknown = await req.json().catch(() => ({}));
        const body = (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody) ? parsedBody : {}) as {
          action?: ControlAction;
          payload?: Record<string, unknown>;
        };
        const action = body.action ?? "status";
        const payload = body.payload ?? {};

        if (action === "ping" || action === "status") {
          return Response.json({
            ok: true,
            action,
            result: {
              ...session,
              connectedClients: wsClients.size,
              logCount: logs.size(),
            },
          });
        }
        if (action === "logs") {
          return Response.json({
            ok: true,
            action,
            result: { entries: logs.query(payload as ControlLogQuery) },
          });
        }
        if (action === "logs:clear") {
          logs.clear();
          return Response.json({ ok: true, action, result: { cleared: true } });
        }

        if (options.onCommand) {
          try {
            const result = await options.onCommand(action, payload);
            // `undefined` means the handler delegated the command to the runtime client.
            if (result !== undefined) return Response.json({ ok: true, action, result });
          } catch (err) {
            return Response.json(
              { ok: false, action, error: err instanceof Error ? err.message : String(err) },
              { status: 500 },
            );
          }
        }

        if (wsClients.size > 0) {
          try {
            const result = await requestFromClient(action, payload);
            return Response.json({ ok: true, action, result });
          } catch (err) {
            return Response.json(
              { ok: false, action, error: err instanceof Error ? err.message : String(err) },
              { status: 500 },
            );
          }
        }

        return Response.json({
          ok: true,
          action,
          result: { dispatched: false, reason: "No active browser client connected" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        // Unauthenticated sockets are dropped if they do not authenticate promptly.
        ws.data.authTimer = setTimeout(() => {
          if (!ws.data.authed) ws.close(1008, "auth timeout");
        }, 5000);
      },
      close(ws) {
        if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
        wsClients.delete(ws);
      },
      message(ws, raw) {
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: unknown;
            token?: string;
            entry?: Parameters<LogRingBuffer["push"]>[0];
            id?: string | undefined;
            ok?: boolean;
            result?: unknown;
            error?: string;
          } | null;
          if (!ws.data.authed) {
            if (msg?.type === "auth" && safeTokenEqual(msg.token, token)) {
              ws.data.authed = true;
              if (ws.data.authTimer) clearTimeout(ws.data.authTimer);
              wsClients.add(ws);
              ws.send(JSON.stringify({ type: "auth:ok" }));
            } else {
              ws.close(1008, "unauthorized");
            }
            return;
          }
          if (msg?.type === "log" && msg.entry) {
            logs.push(msg.entry);
          } else if (msg?.type === "rpc:result" && msg.id && pendingRpc.has(msg.id)) {
            const p = pendingRpc.get(msg.id)!;
            pendingRpc.delete(msg.id);
            if (msg.ok) p.resolve(msg.result);
            else p.reject(new Error(msg.error || "Control command failed"));
          }
        } catch { /* ignore */ }
      },
    },
  });

  const session: ControlSessionInfo = {
    pid: process.pid,
    port: server.port!,
    wsUrl: `ws://127.0.0.1:${server.port}/ws`,
    httpUrl: `http://127.0.0.1:${server.port}/control`,
    token,
    rootDir: absRoot,
    ...(options.browser ? { browser: options.browser } : {}),
    ...(options.outDir ? { outDir: options.outDir } : {}),
    startedAt: new Date().toISOString(),
  };

  const sessionPath = getControlSessionPath(absRoot);
  await mkdir(join(absRoot, ".extkit"), { recursive: true });
  const browserPath = options.browser ? getControlSessionPath(absRoot, options.browser) : undefined;
  for (const path of [sessionPath, browserPath]) {
    if (!path) continue;
    await writeFileRetrying(path, JSON.stringify(session, null, 2) + "\n");
    await chmod(path, 0o600).catch(() => {});
  }

  return {
    session,
    logs,
    pushLog(entry) {
      return logs.push(entry);
    },
    broadcastCommand(action, payload) {
      const msg = JSON.stringify({ type: "command", action, payload });
      for (const ws of wsClients) {
        try {
          ws.send(msg);
        } catch { /* ignore */ }
      }
    },
    requestCommand: requestFromClient,
    clientCount: () => wsClients.size,
    async setDebugUrl(url: string) {
      session.debugUrl = url;
      for (const path of [sessionPath, browserPath]) {
        if (!path) continue;
        // Only rewrite a file that is still ours.
        const onDisk = (await Bun.file(path).json().catch(() => undefined)) as { token?: string } | undefined;
        if (onDisk?.token !== token) continue;
        await writeFileRetrying(path, JSON.stringify(session, null, 2) + "\n");
        await chmod(path, 0o600).catch(() => {});
      }
    },
    async stop() {
      for (const [, p] of pendingRpc) {
        p.reject(new Error("Control bridge stopped"));
      }
      pendingRpc.clear();
      server.stop(true);
      // Stopping is asynchronous, so a dev server started right after may already have written its own session file
      // here. Only remove the file if it is still ours.
      for (const path of [sessionPath, browserPath]) {
        if (!path) continue;
        const onDisk = (await Bun.file(path).json().catch(() => undefined)) as { token?: string } | undefined;
        if (!onDisk || onDisk.token === token) await rm(path, { force: true }).catch(() => {});
      }
    },
  };
}

/** What `sendControlCommandToAll` returns: one answer (or error) per running browser. */
export interface ControlAllResult {
  ok: boolean;
  action: ControlAction;
  result: { browsers: Record<string, { ok: boolean; result?: unknown; error?: string }> };
  error?: string;
}

/** Sends the command to every browser that has a dev session, and reports each browser's answer. */
export async function sendControlCommandToAll(
  rootDir: string,
  action: ControlAction,
  payload: Record<string, unknown> = {},
): Promise<ControlAllResult> {
  const browsers = await listControlSessionBrowsers(rootDir);
  if (browsers.length === 0) {
    throw new Error(`No dev session is running in ${resolve(rootDir)}. Run \`extkit dev\` first.`);
  }
  const out: ControlAllResult["result"]["browsers"] = {};
  await Promise.all(
    browsers.map(async (b) => {
      try {
        const r = await sendControlCommand(rootDir, action, payload, { browser: b });
        out[b] = { ok: r.ok, ...(r.result !== undefined ? { result: r.result } : {}), ...(r.error ? { error: r.error } : {}) };
      } catch (err) {
        out[b] = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  const failed = Object.entries(out).filter(([, v]) => !v.ok).map(([b]) => b);
  return {
    ok: failed.length === 0,
    action,
    result: { browsers: Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b))) },
    ...(failed.length > 0 ? { error: `Failed for: ${failed.join(", ")}` } : {}),
  };
}

/**
 * Sends a control command to a running dev session via `.extkit/control-session.json`.
 */
export async function sendControlCommand<T = unknown>(
  rootDir: string,
  action: ControlAction,
  payload: Record<string, unknown> = {},
  options: { browser?: string | undefined } = {},
): Promise<{ ok: boolean; action: ControlAction; result?: T; error?: string }> {
  const session = await readControlSession(rootDir, options.browser);
  if (!session) {
    if (options.browser) {
      const running = await listControlSessionBrowsers(rootDir);
      throw new Error(
        `No dev session is running for ${options.browser}.${running.length > 0 ? ` Running: ${running.join(", ")}.` : ""} Run \`extkit dev -b ${options.browser}\` first.`,
      );
    }
    throw new Error(
      `No active control session found at ${getControlSessionPath(rootDir)}. Run \`extkit dev\` first.`,
    );
  }
  const res = await fetch(session.httpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify({ action, payload }),
  });
  return (await res.json()) as { ok: boolean; action: ControlAction; result?: T; error?: string };
}
