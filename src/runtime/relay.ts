// Calls from the background into the content scripts of a tab: the other direction of `registerRpcService` / `createRpcClient`.
// A content script registers a service; the background picks the tab, and the frame or the document inside it, and calls the service's methods
// as typed functions. `toFrames` calls every frame of a tab and reports, per frame, what it answered or why it did not.

/** Any function shape; `never` parameters accept every concrete signature without using `any`. */
type RelayFunction = (...args: never[]) => unknown;

/** What a service's methods look like to the caller: the same arguments, and the result in a promise. */
export type Remote<T extends Record<string, RelayFunction>> = {
  [K in keyof T]: (...args: Parameters<T[K]>) => Promise<Awaited<ReturnType<T[K]>>>;
};

/** One frame's answer to a call made to every frame of a tab. */
export type RelayOutcome<R> =
  | { frameId: number; documentId?: string | undefined; url?: string | undefined; status: "fulfilled"; value: R }
  | { frameId: number; documentId?: string | undefined; url?: string | undefined; status: "rejected"; error: string; kind: RelayFailureKind };

/**
 * Why a call did not return a value: `remote` (the service ran and threw, or nothing there registered it), `delivery` (the browser could not hand
 * over the message), `timeout` (no answer within `timeoutMs`), `target-gone` (the tab, frame or document no longer exists).
 */
export type RelayFailureKind = "remote" | "delivery" | "timeout" | "target-gone";

/** The error a relay call throws; `kind` says why, so a caller can retry a `timeout` and drop a `target-gone`. */
export class RelayError extends Error {
  readonly kind: RelayFailureKind;
  constructor(kind: RelayFailureKind, text: string) {
    super(text);
    this.name = "RelayError";
    this.kind = kind;
  }
}

/** The same methods, called on every frame: each result is the list of the frames' outcomes. */
export type RemoteFrames<T extends Record<string, RelayFunction>> = {
  [K in keyof T]: (...args: Parameters<T[K]>) => Promise<Array<RelayOutcome<Awaited<ReturnType<T[K]>>>>>;
};

/** Where a call goes: a tab, and optionally one frame of it and one document in that frame. */
export interface RelayTarget {
  tabId: number;
  /** The frame (0 is the top frame). Without it the message goes to the top frame. */
  frameId?: number | undefined;
  /** One document of the frame (Chrome 106+); the call fails if the frame has since loaded another document. */
  documentId?: string | undefined;
  /** Give up on the answer after this many milliseconds (the call then fails with kind `timeout`). Without it the call waits for the browser. */
  timeoutMs?: number | undefined;
}

export interface RelayFramesOptions {
  /** Each frame gets this long to answer; a frame that does not is reported with kind `timeout` and the others are not held up. */
  timeoutMs?: number | undefined;
  /** Only these frames. */
  frameIds?: number[] | undefined;
  /** Only these documents (a frame that has since loaded another document is left out). */
  documentIds?: string[] | undefined;
  /** Only the frames this returns true for (it sees the frame's address and ids). */
  filter?: ((frame: { frameId: number; parentFrameId: number; url: string; documentId?: string | undefined }) => boolean) | undefined;
}

interface RelayReply {
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface RelayFrameInfo {
  frameId: number;
  parentFrameId: number;
  url: string;
  documentId?: string | undefined;
  errorOccurred?: boolean | undefined;
}

interface RelayApi {
  runtime?: {
    id?: string | undefined;
    onMessage?: {
      addListener(listener: (msg: unknown, sender: { id?: string | undefined } | undefined, sendResponse: (res: unknown) => void) => unknown): void;
    };
  };
  tabs?: {
    sendMessage?(tabId: number, message: unknown, options?: { frameId?: number; documentId?: string }): Promise<RelayReply | undefined> | unknown;
  };
  webNavigation?: {
    getAllFrames?(details: { tabId: number }): Promise<RelayFrameInfo[] | null | undefined> | unknown;
  };
}

const relayGlobals = globalThis as unknown as { browser?: RelayApi | undefined; chrome?: RelayApi | undefined };
const api = (): RelayApi | undefined => relayGlobals.browser ?? relayGlobals.chrome;

export interface RelayRequestMessage {
  __extkitRelay: true;
  service: string;
  method: string;
  args: unknown[];
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Registers the methods other parts of the extension can call in this content script (or any page of the extension). The background reaches
 * them with `createRelayClient`. Only messages from this extension are answered.
 */
export function registerRelayService<T extends Record<string, RelayFunction>>(serviceName: string, handlers: T): T {
  const runtime = api()?.runtime;
  if (!runtime?.onMessage) return handlers;
  runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const req = msg as Partial<RelayRequestMessage> | undefined;
    if (!req?.__extkitRelay || req.service !== serviceName || !req.method) return;
    if (sender?.id && runtime.id && sender.id !== runtime.id) {
      sendResponse({ ok: false, error: `Unauthorized relay sender "${sender.id}"` } satisfies RelayReply);
      return true;
    }
    const fn = Object.hasOwn(handlers, req.method) ? handlers[req.method] : undefined;
    if (typeof fn !== "function") return;
    try {
      Promise.resolve((fn as (...args: unknown[]) => unknown)(...(req.args ?? [])))
        .then((result) => sendResponse({ ok: true, result } satisfies RelayReply))
        .catch((err: unknown) => sendResponse({ ok: false, error: message(err) } satisfies RelayReply));
    } catch (err) {
      sendResponse({ ok: false, error: message(err) } satisfies RelayReply);
    }
    return true;
  });
  return handlers;
}

/** What the browser says when the tab, frame or document is no longer there. */
const GONE = /no tab with id|no frame with id|frame with id|document.*(?:not found|no longer|does not exist)|tab.*(?:closed|was removed)|receiving end does not exist|no matching/i;

async function send(serviceName: string, method: string, args: unknown[], target: RelayTarget): Promise<unknown> {
  const tabs = api()?.tabs;
  if (!tabs?.sendMessage) throw new Error(`tabs.sendMessage is unavailable, so ${serviceName}.${method} cannot reach tab ${target.tabId}. Call it from the background.`);
  const payload = { __extkitRelay: true, service: serviceName, method, args } satisfies RelayRequestMessage;
  const options = {
    ...(target.frameId !== undefined ? { frameId: target.frameId } : {}),
    ...(target.documentId !== undefined ? { documentId: target.documentId } : {}),
  };
  const where = `tab ${target.tabId}${target.frameId !== undefined ? ` frame ${target.frameId}` : ""}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sent = Promise.resolve(tabs.sendMessage(target.tabId, payload, Object.keys(options).length > 0 ? options : undefined)).catch((err: unknown) => {
    const text = message(err);
    throw new RelayError(GONE.test(text) ? "target-gone" : "delivery", `${serviceName}.${method} could not reach ${where}: ${text}`);
  });
  const waited =
    target.timeoutMs !== undefined && target.timeoutMs > 0
      ? Promise.race([
          sent,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new RelayError("timeout", `${serviceName}.${method} did not answer from ${where} within ${target.timeoutMs} ms.`)), target.timeoutMs);
          }),
        ])
      : sent;
  const res = (await waited.finally(() => timer !== undefined && clearTimeout(timer))) as RelayReply | undefined;
  if (!res) throw new RelayError("remote", `No answer from ${serviceName}.${method} in ${where}: nothing there registered "${serviceName}".`);
  if (!res.ok) throw new RelayError("remote", res.error ?? `Relay error in ${serviceName}.${method}`);
  return res.result;
}

async function framesOf(tabId: number, options: RelayFramesOptions): Promise<RelayFrameInfo[]> {
  const getAllFrames = api()?.webNavigation?.getAllFrames;
  if (!getAllFrames) throw new Error('Calling every frame needs the "webNavigation" permission (it lists the frames of a tab). Add it to the manifest, or call one frame with `to({ tabId, frameId })`.');
  const frames = ((await getAllFrames.call(api()?.webNavigation, { tabId })) as RelayFrameInfo[] | null | undefined) ?? [];
  return frames.filter(
    (f) =>
      !f.errorOccurred &&
      (!options.frameIds || options.frameIds.includes(f.frameId)) &&
      (!options.documentIds || (f.documentId !== undefined && options.documentIds.includes(f.documentId))) &&
      (!options.filter || options.filter({ frameId: f.frameId, parentFrameId: f.parentFrameId, url: f.url, documentId: f.documentId })),
  );
}

/**
 * The background's side: `to({ tabId, frameId?, documentId? })` calls one place, `toFrames(tabId)` calls every frame of the tab and returns one
 * outcome per frame (a frame without the service answers with an error, which is not a failure of the others).
 */
export function createRelayClient<T extends Record<string, RelayFunction>>(
  serviceName: string,
): { to(target: RelayTarget): Remote<T>; toFrames(tabId: number, options?: RelayFramesOptions): RemoteFrames<T> } {
  return {
    to(target) {
      return new Proxy({} as Remote<T>, {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          return (...args: unknown[]) => send(serviceName, prop, args, target);
        },
      });
    },
    toFrames(tabId, options = {}) {
      return new Proxy({} as RemoteFrames<T>, {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          return async (...args: unknown[]) => {
            const frames = await framesOf(tabId, options);
            return Promise.all(
              frames.map(async (frame): Promise<RelayOutcome<unknown>> => {
                const where = { frameId: frame.frameId, ...(frame.documentId !== undefined ? { documentId: frame.documentId } : {}), url: frame.url };
                try {
                  // The document is pinned too, so a frame that navigated meanwhile is reported instead of answering for the wrong page.
                  const value = await send(serviceName, prop, args, { tabId, frameId: frame.frameId, ...(frame.documentId !== undefined ? { documentId: frame.documentId } : {}), timeoutMs: options.timeoutMs });
                  return { ...where, status: "fulfilled", value };
                } catch (err) {
                  return { ...where, status: "rejected", error: message(err), kind: err instanceof RelayError ? err.kind : "delivery" };
                }
              }),
            );
          };
        },
      });
    },
  };
}
