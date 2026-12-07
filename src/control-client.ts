export type ControlStorageAreaName = "local" | "sync" | "session" | "managed";

export type ControlStorageOperation = "get" | "set" | "remove";

export interface ControlCommandContext {
  action: string;
  id?: string;
}

export type ControlCommandHandler = (
  payload: Record<string, unknown>,
  context: ControlCommandContext,
) => unknown | Promise<unknown>;

export interface ControlClientLogEntry {
  level?: "log" | "info" | "warn" | "error" | "debug";
  context?: string;
  text: string;
  url?: string;
  tabId?: number;
}

export interface ControlBridgeClientOptions {
  /** `wsUrl` from `.bunext/control-session.json` (or `readControlSession()`). */
  url?: string;
  /** Override or add command handlers. Defaults handle `act` and `storage`. */
  handlers?: Record<string, ControlCommandHandler>;
  /** First reconnect delay in milliseconds (default: 500). */
  reconnectDelayMs?: number;
  /** Upper bound for the reconnect backoff in milliseconds (default: 10000). */
  maxReconnectDelayMs?: number;
}

export interface ControlBridgeClientHandle {
  readonly url: string;
  /** Resolves on the first successful connection. */
  readonly ready: Promise<void>;
  readonly connected: boolean;
  /** Send a raw frame, e.g. `{ type: "log", entry }`. */
  send: (frame: Record<string, unknown>) => void;
  /** Append an entry to the dev session's log ring buffer. */
  log: (entry: ControlClientLogEntry) => void;
  /** Stop reconnecting and close the socket. */
  close: () => void;
}

const STORAGE_AREAS: ControlStorageAreaName[] = ["local", "sync", "session", "managed"];

function getBrowserApi(): any {
  return (globalThis as any).browser ?? (globalThis as any).chrome;
}

function parseStorageKey(rawKey: string): { area: ControlStorageAreaName; key: string } {
  const idx = rawKey.indexOf(":");
  if (idx > 0) {
    const area = rawKey.slice(0, idx) as ControlStorageAreaName;
    if (STORAGE_AREAS.includes(area)) return { area, key: rawKey.slice(idx + 1) };
  }
  return { area: "local", key: rawKey };
}

async function dispatchStorage(
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const op = String(payload.op ?? "get") as ControlStorageOperation;
  const rawKey = typeof payload.key === "string" ? payload.key : "";
  if (!rawKey) throw new Error('storage: "key" is required');
  const { area, key } = parseStorageKey(rawKey);
  const areaApi = getBrowserApi()?.storage?.[area];
  if (!areaApi) throw new Error(`storage.${area} is unavailable in this context`);

  if (op === "get") {
    const result = (await areaApi.get(key)) as Record<string, unknown> | undefined;
    return { op, area, key, value: result?.[key] ?? null };
  }
  if (op === "set") {
    const value = payload.value;
    await areaApi.set({ [key]: value });
    return { op, area, key, value };
  }
  if (op === "remove") {
    await areaApi.remove(key);
    return { op, area, key, removed: true };
  }
  throw new Error(`unknown storage op "${op}" (expected get, set or remove)`);
}

async function dispatchAct(
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const api = getBrowserApi();
  const actionApi = api?.action ?? api?.browserAction;
  const openPopup = actionApi?.openPopup;
  if (typeof openPopup === "function") {
    try {
      await openPopup.call(actionApi);
      return { acted: true, target: "action-popup" };
    } catch {
      // Firefox and ungestured Chrome calls can reject; fall through to the event.
    }
  }
  const g = globalThis as any;
  try {
    if (typeof g.dispatchEvent === "function" && typeof g.CustomEvent === "function") {
      g.dispatchEvent(new g.CustomEvent("extkit:act", { detail: payload }));
    }
  } catch {}
  return { acted: false, dispatched: true, event: "extkit:act" };
}

const DEFAULT_HANDLERS: Record<string, ControlCommandHandler> = {
  act: (payload) => dispatchAct(payload),
  storage: (payload) => dispatchStorage(payload),
};

/**
 * Connects to a running `extkit dev` control bridge and answers command frames.
 * `extkit dev` injects an equivalent client into the background bundle; use this
 * when you need one from a content script, a test, or your own bridge.
 */
export function connectControlBridge(
  options: ControlBridgeClientOptions = {},
): ControlBridgeClientHandle {
  const url = options.url ?? (globalThis as any).__EXTKIT_CONTROL_URL;
  if (typeof url !== "string" || !url) {
    throw new Error(
      "[extkit] connectControlBridge requires a ws:// URL; read it from .bunext/control-session.json",
    );
  }
  const g = globalThis as any;
  if (typeof g.WebSocket !== "function") {
    throw new Error("[extkit] WebSocket is not available in this context");
  }

  const handlers: Record<string, ControlCommandHandler> = {
    ...DEFAULT_HANDLERS,
    ...options.handlers,
  };
  const initialDelay = Math.max(50, options.reconnectDelayMs ?? 500);
  const maxDelay = Math.max(initialDelay, options.maxReconnectDelayMs ?? 10_000);

  let socket: WebSocket | undefined;
  let closed = false;
  let delay = initialDelay;
  let settled = false;
  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Connecting is best-effort; keep an unobserved failure from surfacing as unhandled.
  void ready.catch(() => {});

  const send = (frame: Record<string, unknown>) => {
    try {
      if (socket && socket.readyState === 1) socket.send(JSON.stringify(frame));
    } catch {}
  };

  const handleFrame = async (raw: unknown) => {
    let message: any;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!message || message.type !== "command" || typeof message.action !== "string") return;

    const id = typeof message.id === "string" ? message.id : undefined;
    const context: ControlCommandContext = id
      ? { action: message.action, id }
      : { action: message.action };
    const handler = handlers[message.action];
    let ok = true;
    let result: unknown;
    let error: string | undefined;

    if (!handler) {
      ok = false;
      error = `No runtime handler for "${message.action}"`;
    } else {
      try {
        result = await handler(
          (message.payload ?? {}) as Record<string, unknown>,
          context,
        );
      } catch (err) {
        ok = false;
        error = err instanceof Error ? err.message : String(err);
      }
    }

    if (id) {
      send({ type: "rpc:result", id, ok, ...(ok ? { result } : { error }) });
    } else if (!ok) {
      try {
        (g.console ?? console).warn(`[extkit] ${error}`);
      } catch {}
    }
  };

  const connect = () => {
    if (closed) return;
    let next: WebSocket;
    try {
      next = new g.WebSocket(url);
    } catch (err) {
      if (!settled) {
        settled = true;
        rejectReady(err instanceof Error ? err : new Error(String(err)));
      }
      return;
    }
    socket = next;
    next.onopen = () => {
      delay = initialDelay;
      if (!settled) {
        settled = true;
        resolveReady();
      }
    };
    next.onmessage = (event: MessageEvent) => {
      void handleFrame(event.data);
    };
    next.onclose = () => {
      if (closed) return;
      const timer = setTimeout(connect, delay) as unknown as { unref?: () => void };
      timer.unref?.();
      delay = Math.min(delay * 2, maxDelay);
    };
  };

  connect();

  return {
    url,
    ready,
    get connected() {
      return socket?.readyState === 1;
    },
    send,
    log(entry) {
      send({
        type: "log",
        entry: {
          level: entry.level ?? "log",
          context: entry.context ?? "runtime",
          ...(entry.url ? { url: entry.url } : {}),
          ...(entry.tabId !== undefined ? { tabId: entry.tabId } : {}),
          text: entry.text,
        },
      });
    },
    close() {
      closed = true;
      try {
        socket?.close();
      } catch {}
    },
  };
}
