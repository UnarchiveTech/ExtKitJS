import type { BunPlugin } from "bun";
import { resolveRuntimeModule } from "./runtime-resolve";

export interface RpcRequestMessage {
  __bunextRpc: true;
  service: string;
  method: string;
  args: unknown[];
}

/**
 * Registers handlers in the background service worker for an RPC service.
 */
export function registerRpcService<T extends Record<string, (...args: any[]) => any>>(
  serviceName: string,
  handlers: T,
): T {
  const chromeApi = (globalThis as any).chrome ?? (globalThis as any).browser;
  if (!chromeApi?.runtime?.onMessage) return handlers;
  chromeApi.runtime.onMessage.addListener(
    (msg: unknown, sender: { id?: string } | undefined, sendResponse: (res: unknown) => void) => {
      const req = msg as Partial<RpcRequestMessage> | undefined;
      if (!req?.__bunextRpc || req.service !== serviceName || !req.method) return;
      if (sender?.id && chromeApi?.runtime?.id && sender.id !== chromeApi.runtime.id) {
        sendResponse({ ok: false, error: `Unauthorized RPC sender "${sender.id}"` });
        return true;
      }
      const fn = Object.hasOwn(handlers, req.method) ? handlers[req.method] : undefined;
      if (typeof fn !== "function") return;
      try {
        Promise.resolve(fn(...(req.args ?? [])))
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
    const browserApi = (globalThis as any).browser;
    const chromeApi = browserApi ?? (globalThis as any).chrome;
    if (!chromeApi?.runtime?.sendMessage) {
      reject(new Error(`chrome.runtime.sendMessage unavailable for RPC ${serviceName}.${method}`));
      return;
    }
    const payload = {
      __bunextRpc: true,
      service: serviceName,
      method,
      args,
    } satisfies RpcRequestMessage;

    const handleResponse = (res?: { ok: boolean; result?: unknown; error?: string }) => {
      if (!res) {
        reject(new Error(`No response from RPC ${serviceName}.${method}`));
      } else if (!res.ok) {
        reject(new Error(res.error ?? `RPC error in ${serviceName}.${method}`));
      } else {
        resolve(res.result);
      }
    };

    if (browserApi?.runtime?.sendMessage) {
      Promise.resolve(browserApi.runtime.sendMessage(payload)).then(handleResponse, reject);
      return;
    }

    const maybePromise = chromeApi.runtime.sendMessage(payload, handleResponse);
    if (maybePromise && typeof maybePromise.then === "function") {
      maybePromise.then(handleResponse, reject);
    }
  });
}

/**
 * Creates a typed client proxy for calling background RPC methods from popup/content scripts.
 */
export function createRpcClient<T extends Record<string, (...args: any[]) => Promise<any>>>(
  serviceName: string,
): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return (...args: unknown[]) => sendRuntimeRpc(serviceName, prop, args);
    },
  });
}

/**
 * BunPlugin that rewrites `*.rpc.ts` imports in non-background contexts (popup/content)
 * into lightweight `createRpcClient(...)` stubs using `Bun.Transpiler.scan()`.
 */
export function createRpcPlugin(context: "background" | "client" | "main-world"): BunPlugin {
  return {
    name: "bunext-rpc",
    setup(builder) {
      if (context === "background") return;

      const transpiler = new Bun.Transpiler({ loader: "ts" });
      const clientEntry = resolveRuntimeModule("client");
      const factoryName = context === "main-world" ? "createMainWorldRpcClient" : "createRpcClient";
      builder.onLoad({ filter: /\.rpc\.[cm]?[tj]sx?$/ }, async (args) => {
        const source = await Bun.file(args.path).text();
        const { exports } = transpiler.scan(source);
        const fileBase = (args.path.replaceAll("\\", "/").split("/").pop() ?? "rpc").replace(
          /\.rpc\.[cm]?[tj]sx?$/,
          "",
        );
        const stripped = source
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        const regMatch = stripped.match(/registerRpcService\(\s*["'`]([^"'`]+)["'`]/);
        const serviceName = regMatch?.[1] ?? fileBase;

        const hasDefaultService = /export\s+default\s+registerRpcService\b/.test(stripped);
        const serviceConstMatch = stripped.match(
          /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*registerRpcService\b/,
        );
        const serviceConstName = serviceConstMatch?.[1];
        const methodNames = exports.filter((e) => e !== "default" && e !== serviceConstName);

        const lines = [
          `import { ${factoryName} } from ${JSON.stringify(clientEntry)};`,
          `const __client = ${factoryName}(${JSON.stringify(serviceName)});`,
          ...(hasDefaultService ? [`export default __client;`] : []),
          ...(serviceConstName ? [`export const ${serviceConstName} = __client;`] : []),
          ...methodNames.map(
            (name) => `export const ${name} = (...args) => __client[${JSON.stringify(name)}](...args);`,
          ),
        ];

        return {
          contents: lines.join("\n"),
          loader: "ts",
        };
      });
    },
  };
}

export interface MainWorldRpcRequest {
  __bunextMainRpc: true;
  id: string;
  service: string;
  method: string;
  args: unknown[];
}

export interface MainWorldRpcResponse {
  __bunextMainRpcReply: true;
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
    if (!req?.__bunextMainRpc || !req.id || !req.service || !req.method) return;
    const reqId: string = req.id;

    if (!allowed.has(req.service)) {
      window.postMessage(
        {
          __bunextMainRpcReply: true,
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
            __bunextMainRpcReply: true,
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
            __bunextMainRpcReply: true,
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
export function createMainWorldRpcClient<T extends Record<string, (...args: any[]) => Promise<any>>>(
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
            if (!res?.__bunextMainRpcReply || res.id !== id) return;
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
              __bunextMainRpc: true,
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
  raw: any;
}

function wrapPort<TSend = unknown, TRecv = unknown>(rawPort: any): RpcPortChannel<TSend, TRecv> {
  return {
    send(data: TSend) {
      rawPort.postMessage(data);
    },
    onMessage(cb: (data: TRecv) => void) {
      rawPort.onMessage?.addListener(cb);
      return () => rawPort.onMessage?.removeListener?.(cb);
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
  const chromeApi = (globalThis as any).browser ?? (globalThis as any).chrome;
  if (!chromeApi?.runtime?.onConnect?.addListener) return () => {};
  const listener = (port: any) => {
    if (port?.name !== portName) return;
    void handler(wrapPort<TSend, TRecv>(port));
  };
  chromeApi.runtime.onConnect.addListener(listener);
  return () => chromeApi.runtime.onConnect?.removeListener?.(listener);
}

/**
 * Opens a long-lived streaming `runtime.Port` channel to a background `registerRpcPort()` handler.
 */
export function createRpcPortClient<TSend = unknown, TRecv = unknown>(
  portName: string,
): RpcPortChannel<TSend, TRecv> {
  const chromeApi = (globalThis as any).browser ?? (globalThis as any).chrome;
  if (!chromeApi?.runtime?.connect) {
    throw new Error(`runtime.connect unavailable for RPC port "${portName}"`);
  }
  const port = chromeApi.runtime.connect({ name: portName });
  return wrapPort<TSend, TRecv>(port);
}
