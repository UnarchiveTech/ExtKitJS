/** The part of a runtime `Port` the RPC helpers use; listener hooks are optional because ports differ per browser. */
export interface RpcRawPort {
  name?: string | undefined;
  postMessage(message: unknown): void;
  disconnect?(): void;
  onMessage?: {
    addListener(listener: (message: never) => void): void;
    removeListener?(listener: (message: never) => void): void;
  };
  onDisconnect?: {
    addListener(listener: () => void): void;
    removeListener?(listener: () => void): void;
  };
}

interface RpcRuntimeResponse {
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** The slice of `browser`/`chrome` the RPC layer touches; absent members mean the API is unavailable here. */
interface RpcExtensionApi {
  runtime?: {
    id?: string | undefined;
    onMessage?: {
      addListener(
        listener: (msg: unknown, sender: { id?: string | undefined } | undefined, sendResponse: (res: unknown) => void) => unknown,
      ): void;
    };
    sendMessage?(message: unknown, callback?: (res?: RpcRuntimeResponse) => void): unknown;
    connect?(info: { name: string }): RpcRawPort;
    onConnect?: {
      addListener?(listener: (port: RpcRawPort | undefined) => void): void;
      removeListener?(listener: (port: RpcRawPort | undefined) => void): void;
    };
  };
}

const rpcGlobals = globalThis as unknown as { browser?: RpcExtensionApi | undefined; chrome?: RpcExtensionApi | undefined };

/** Any function shape; `never` parameters accept every concrete signature without using `any`. */
type RpcFunction = (...args: never[]) => unknown;

export interface RpcRequestMessage {
  __extkitRpc: true;
  service: string;
  method: string;
  args: unknown[];
}

/**
 * Registers handlers in the background service worker for an RPC service.
 */
export function registerRpcService<T extends Record<string, RpcFunction>>(
  serviceName: string,
  handlers: T,
): T {
  const chromeApi = rpcGlobals.chrome ?? rpcGlobals.browser;
  if (!chromeApi?.runtime?.onMessage) return handlers;
  chromeApi.runtime.onMessage.addListener(
    (msg: unknown, sender: { id?: string | undefined } | undefined, sendResponse: (res: unknown) => void) => {
      const req = msg as Partial<RpcRequestMessage> | undefined;
      if (!req?.__extkitRpc || req.service !== serviceName || !req.method) return;
      if (sender?.id && chromeApi?.runtime?.id && sender.id !== chromeApi.runtime.id) {
        sendResponse({ ok: false, error: `Unauthorized RPC sender "${sender.id}"` });
        return true;
      }
      const fn = Object.hasOwn(handlers, req.method) ? handlers[req.method] : undefined;
      if (typeof fn !== "function") return;
      try {
        Promise.resolve((fn as (...args: unknown[]) => unknown)(...(req.args ?? [])))
          .then((result) => sendResponse({ ok: true, result }))
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          );
      } catch (err: unknown) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    },
  );
  return handlers;
}

function sendRuntimeRpc(serviceName: string, method: string, args: unknown[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const browserApi = rpcGlobals.browser;
    const chromeApi = browserApi ?? rpcGlobals.chrome;
    if (!chromeApi?.runtime?.sendMessage) {
      reject(new Error(`chrome.runtime.sendMessage unavailable for RPC ${serviceName}.${method}`));
      return;
    }
    const payload = {
      __extkitRpc: true,
      service: serviceName,
      method,
      args,
    } satisfies RpcRequestMessage;

    const handleResponse = (res?: RpcRuntimeResponse) => {
      if (!res) {
        reject(new Error(`No response from RPC ${serviceName}.${method}`));
      } else if (!res.ok) {
        reject(new Error(res.error ?? `RPC error in ${serviceName}.${method}`));
      } else {
        resolve(res.result);
      }
    };

    if (browserApi?.runtime?.sendMessage) {
      Promise.resolve(browserApi.runtime.sendMessage(payload) as Promise<RpcRuntimeResponse | undefined>).then(
        handleResponse,
        reject,
      );
      return;
    }

    const maybePromise = chromeApi.runtime.sendMessage(payload, handleResponse) as Promise<RpcRuntimeResponse | undefined> | undefined;
    if (maybePromise && typeof maybePromise.then === "function") {
      maybePromise.then(handleResponse, reject);
    }
  });
}

/**
 * Creates a typed client proxy for calling background RPC methods from popup/content scripts.
 */
export function createRpcClient<T extends Record<string, (...args: never[]) => Promise<unknown>>>(
  serviceName: string,
): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return (...args: unknown[]) => sendRuntimeRpc(serviceName, prop, args);
    },
  });
}

export interface MainWorldRpcRequest {
  __extkitMainRpc: true;
  id: string;
  service: string;
  method: string;
  args: unknown[];
}

export interface MainWorldRpcResponse {
  __extkitMainRpcReply: true;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/**
 * Isolated-world content script relay that forwards `window.postMessage` RPC requests
 * from `world: "MAIN"` scripts to background `registerRpcService` handlers.
 * Default-deny: only services explicitly listed in `allowedServices` may be invoked.
 */
export function registerMainWorldRpcRelay(allowedServices: string[] = []): () => void {
  if (typeof window === "undefined") return () => {};
  const allowed = new Set(allowedServices);

  const onMessage = (event: MessageEvent) => {
    if (event.source !== window) return;
    const req = event.data as Partial<MainWorldRpcRequest> | undefined;
    if (!req?.__extkitMainRpc || !req.id || !req.service || !req.method) return;
    const reqId: string = req.id;

    if (!allowed.has(req.service)) {
      window.postMessage(
        {
          __extkitMainRpcReply: true,
          id: reqId,
          ok: false,
          error: `RPC service "${req.service}" is not allowed from MAIN world`,
        } satisfies MainWorldRpcResponse,
        "*",
      );
      return;
    }

    void sendRuntimeRpc(req.service, req.method, req.args ?? [])
      .then((result) => {
        window.postMessage(
          {
            __extkitMainRpcReply: true,
            id: reqId,
            ok: true,
            result,
          } satisfies MainWorldRpcResponse,
          "*",
        );
      })
      .catch((err: unknown) => {
        window.postMessage(
          {
            __extkitMainRpcReply: true,
            id: reqId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          } satisfies MainWorldRpcResponse,
          "*",
        );
      });
  };

  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/**
 * Typed RPC client for `world: "MAIN"` scripts (which lack `chrome.runtime`),
 * communicating via an isolated-world `registerMainWorldRpcRelay()`.
 */
export function createMainWorldRpcClient<T extends Record<string, (...args: never[]) => Promise<unknown>>>(
  serviceName: string,
  timeoutMs = 15000,
): T {
  let seq = 0;
  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          if (typeof window === "undefined") {
            reject(new Error(`window unavailable for MAIN-world RPC ${serviceName}.${prop}`));
            return;
          }
          const id = `${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
          const timer = setTimeout(() => {
            window.removeEventListener("message", onReply);
            reject(new Error(`MAIN-world RPC timeout for ${serviceName}.${prop}`));
          }, timeoutMs);

          const onReply = (event: MessageEvent) => {
            if (event.source !== window) return;
            const res = event.data as Partial<MainWorldRpcResponse> | undefined;
            if (!res?.__extkitMainRpcReply || res.id !== id) return;
            clearTimeout(timer);
            window.removeEventListener("message", onReply);
            if (!res.ok) {
              reject(new Error(res.error ?? `MAIN-world RPC error in ${serviceName}.${prop}`));
            } else {
              resolve(res.result);
            }
          };

          window.addEventListener("message", onReply);
          window.postMessage(
            {
              __extkitMainRpc: true,
              id,
              service: serviceName,
              method: prop,
              args,
            } satisfies MainWorldRpcRequest,
            "*",
          );
        });
    },
  });
}

export interface RpcPortChannel<TSend = unknown, TRecv = unknown> {
  send: (data: TSend) => void;
  onMessage: (cb: (data: TRecv) => void) => () => void;
  onDisconnect: (cb: () => void) => () => void;
  disconnect: () => void;
  raw: RpcRawPort;
}

function wrapPort<TSend = unknown, TRecv = unknown>(rawPort: RpcRawPort): RpcPortChannel<TSend, TRecv> {
  return {
    send(data: TSend) {
      rawPort.postMessage(data);
    },
    onMessage(cb: (data: TRecv) => void) {
      // The port delivers whatever the other side posted; TRecv is the caller's declared contract for it.
      const listener = cb as (message: never) => void;
      rawPort.onMessage?.addListener(listener);
      return () => rawPort.onMessage?.removeListener?.(listener);
    },
    onDisconnect(cb: () => void) {
      rawPort.onDisconnect?.addListener(cb);
      return () => rawPort.onDisconnect?.removeListener?.(cb);
    },
    disconnect() {
      rawPort.disconnect?.();
    },
    raw: rawPort,
  };
}

/**
 * Registers a long-lived streaming `runtime.Port` handler in the background service worker.
 */
export function registerRpcPort<TSend = unknown, TRecv = unknown>(
  portName: string,
  handler: (channel: RpcPortChannel<TSend, TRecv>) => void | Promise<void>,
): () => void {
  const chromeApi = rpcGlobals.browser ?? rpcGlobals.chrome;
  if (!chromeApi?.runtime?.onConnect?.addListener) return () => {};
  const listener = (port: RpcRawPort | undefined) => {
    if (port?.name !== portName) return;
    void handler(wrapPort<TSend, TRecv>(port));
  };
  chromeApi.runtime.onConnect.addListener(listener);
  return () => chromeApi.runtime?.onConnect?.removeListener?.(listener);
}

/**
 * Opens a long-lived streaming `runtime.Port` channel to a background `registerRpcPort()` handler.
 */
export function createRpcPortClient<TSend = unknown, TRecv = unknown>(
  portName: string,
): RpcPortChannel<TSend, TRecv> {
  const chromeApi = rpcGlobals.browser ?? rpcGlobals.chrome;
  if (!chromeApi?.runtime?.connect) {
    throw new Error(`runtime.connect unavailable for RPC port "${portName}"`);
  }
  const port = chromeApi.runtime.connect({ name: portName });
  return wrapPort<TSend, TRecv>(port);
}
