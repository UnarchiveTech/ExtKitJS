import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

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
  browser?: string;
  outDir?: string;
  startedAt: string;
}

export interface ControlBridgeOptions {
  rootDir: string;
  port?: number;
  browser?: string;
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
  stop: () => Promise<void>;
}

export function getControlSessionPath(rootDir: string): string {
  return join(resolve(rootDir), ".bunext", "control-session.json");
}

export async function readControlSession(rootDir: string): Promise<ControlSessionInfo | undefined> {
  const path = getControlSessionPath(rootDir);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(await Bun.file(path).text()) as ControlSessionInfo;
  } catch {
    return undefined;
  }
}

/**
 * Starts a token-authenticated loopback HTTP + WebSocket control bridge for a running
 * `extkit dev` session, writing `.bunext/control-session.json`.
 */
export async function startControlBridge(options: ControlBridgeOptions): Promise<ControlBridgeHandle> {
  const absRoot = resolve(options.rootDir);
  const token = crypto.randomUUID().replaceAll("-", "");
  const logs = new LogRingBuffer(options.maxLogs ?? 500);
  const wsClients = new Set<any>();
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

  const server = Bun.serve<{ authed: boolean }>({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    fetch: async (req, srv) => {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        if (url.searchParams.get("token") !== token) {
          return new Response("Unauthorized", { status: 401 });
        }
        if (srv.upgrade(req, { data: { authed: true } })) return undefined as any;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (url.pathname === "/control" && req.method === "POST") {
        const auth = req.headers.get("authorization");
        if (auth !== `Bearer ${token}`) {
          return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
        }
        const body = (await req.json().catch(() => ({}))) as {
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
        wsClients.add(ws);
      },
      close(ws) {
        wsClients.delete(ws);
      },
      message(_ws, raw) {
        try {
          const msg = JSON.parse(String(raw)) as any;
          if (msg?.type === "log" && msg.entry) {
            logs.push(msg.entry);
          } else if (msg?.type === "rpc:result" && msg.id && pendingRpc.has(msg.id)) {
            const p = pendingRpc.get(msg.id)!;
            pendingRpc.delete(msg.id);
            if (msg.ok) p.resolve(msg.result);
            else p.reject(new Error(msg.error || "Control command failed"));
          }
        } catch {}
      },
    },
  });

  const session: ControlSessionInfo = {
    pid: process.pid,
    port: server.port!,
    wsUrl: `ws://127.0.0.1:${server.port}/ws?token=${token}`,
    httpUrl: `http://127.0.0.1:${server.port}/control`,
    token,
    rootDir: absRoot,
    ...(options.browser ? { browser: options.browser } : {}),
    ...(options.outDir ? { outDir: options.outDir } : {}),
    startedAt: new Date().toISOString(),
  };

  const sessionPath = getControlSessionPath(absRoot);
  await mkdir(join(absRoot, ".bunext"), { recursive: true });
  await Bun.write(sessionPath, JSON.stringify(session, null, 2) + "\n");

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
        } catch {}
      }
    },
    requestCommand: requestFromClient,
    clientCount: () => wsClients.size,
    async stop() {
      for (const [, p] of pendingRpc) {
        p.reject(new Error("Control bridge stopped"));
      }
      pendingRpc.clear();
      server.stop(true);
      await rm(sessionPath, { force: true }).catch(() => {});
    },
  };
}

/**
 * Sends a control command to a running dev session via `.bunext/control-session.json`.
 */
export async function sendControlCommand<T = unknown>(
  rootDir: string,
  action: ControlAction,
  payload: Record<string, unknown> = {},
): Promise<{ ok: boolean; action: ControlAction; result?: T; error?: string }> {
  const session = await readControlSession(rootDir);
  if (!session) {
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
