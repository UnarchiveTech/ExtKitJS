import { browser } from "./browser-api";
import { applyShadowCss } from "./css";
import { storage } from "../storage";

/**
 * Browser-safe compatibility implementation of `@plasmohq/storage`'s `Storage` class.
 */
export class PlasmoStorage {
  area: "local" | "sync" | "session" | "managed";

  constructor(opts?: { area?: "local" | "sync" | "session" | "managed" }) {
    this.area = opts?.area ?? "local";
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return storage.defineItem<T | undefined>(`${this.area}:${key}`, { fallback: undefined }).getValue();
  }

  async set<T = unknown>(key: string, value: T): Promise<void> {
    await storage.defineItem<T>(`${this.area}:${key}`, { fallback: value }).setValue(value);
  }

  async remove(key: string): Promise<void> {
    await storage.defineItem<unknown>(`${this.area}:${key}`, { fallback: undefined }).removeValue();
  }

  watch(callbacks: Record<string, (change: { newValue: unknown; oldValue: unknown }) => void>): () => void {
    const unsubs = Object.entries(callbacks).map(([key, cb]) =>
      storage
        .defineItem<unknown>(`${this.area}:${key}`, { fallback: undefined })
        .watch((newValue, oldValue) => cb({ newValue, oldValue })),
    );
    return () => unsubs.forEach((u) => u());
  }
}

/**
 * Browser-safe compatibility implementation of `@plasmohq/storage`'s `SecureStorage` class.
 * Requires `setPassword(password)` before `get` or `set`.
 */
export class PlasmoSecureStorage extends PlasmoStorage {
  private pw?: string;

  async setPassword(password: string): Promise<void> {
    this.pw = password;
  }

  private requirePassword(): string {
    if (!this.pw) {
      throw new Error("[extkit/plasmo] SecureStorage requires setPassword(password) before get/set.");
    }
    return this.pw;
  }

  override async get<T = unknown>(key: string): Promise<T | undefined> {
    return storage
      .defineSecureItem<T | undefined>(`${this.area}:${key}`, {
        fallback: undefined,
        password: this.requirePassword(),
      })
      .getValue();
  }

  override async set<T = unknown>(key: string, value: T): Promise<void> {
    await storage
      .defineSecureItem<T>(`${this.area}:${key}`, {
        fallback: value,
        password: this.requirePassword(),
      })
      .setValue(value);
  }
}

export interface PlasmoMessageRequest<TReq = unknown> {
  name: string;
  body?: TReq | undefined;
  tabId?: number;
  extensionId?: string | undefined;
  relayId?: string | undefined;
  targetOrigin?: string | undefined;
}

export interface PlasmoMessageResponse<TRes = unknown> {
  send: (data: TRes) => void;
}

export type PlasmoMessageHandler<TReq = unknown, TRes = unknown> = (
  req: { name: string; body?: TReq | undefined; sender?: unknown },
  res: PlasmoMessageResponse<TRes>,
) => Promise<void> | void;

/** The part of a runtime `Port` used here; listener hooks are optional because ports differ across browsers. */
export interface PlasmoPort {
  name?: string | undefined;
  postMessage?(message: unknown): void;
  disconnect?(): void;
  onMessage?: {
    addListener?<T>(listener: (message: T) => unknown): void;
    removeListener?<T>(listener: (message: T) => unknown): void;
  };
  onDisconnect?: {
    addListener?(listener: () => void): void;
    removeListener?(listener: () => void): void;
  };
}

export interface PlasmoPortListenResult {
  port: PlasmoPort;
  disconnect: () => void;
}

/** What travels through `window.postMessage` for the relay; every field is checked by the receiver. */
interface RelayEnvelope {
  name?: string | undefined;
  relayId?: string | undefined;
  instanceId?: string;
  relayed?: boolean;
  body?: unknown | undefined;
}

const relayData = (event: MessageEvent<unknown>): RelayEnvelope | undefined =>
  event.data && typeof event.data === "object" ? (event.data as RelayEnvelope) : undefined;

type RelayPort = Pick<Window, "addEventListener" | "removeEventListener" | "postMessage">;

function isSameRelayOrigin(event: MessageEvent<unknown>, req: { relayId?: string | undefined; targetOrigin?: string | undefined }): boolean {
  const win = globalThis.window as Window | undefined;
  const expectedOrigin = req.targetOrigin && req.targetOrigin !== "/" ? req.targetOrigin : win?.location?.origin;
  if (expectedOrigin && event.origin && event.origin !== expectedOrigin) return false;
  const data = relayData(event);
  if (req.relayId && data?.relayId && data.relayId !== req.relayId) return false;
  return Boolean(data);
}

function createRelayInstanceId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function sendToBackground<TReq = unknown, TRes = unknown>(
  req: PlasmoMessageRequest<TReq>,
): Promise<TRes> {
  const payload = { __plasmoMsg: req.name, name: req.name, body: req.body };
  if (req.extensionId) {
    return browser.runtime.sendMessage(req.extensionId, payload);
  }
  return browser.runtime.sendMessage(payload);
}

export async function sendToContentScript<TReq = unknown, TRes = unknown>(
  req: PlasmoMessageRequest<TReq>,
): Promise<TRes | undefined> {
  let tabId = typeof req.tabId === "number" ? req.tabId : undefined;
  if (tabId === undefined) {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  }
  if (!tabId) return undefined;
  return browser.tabs.sendMessage(tabId, { __plasmoMsg: req.name, name: req.name, body: req.body });
}

export const sendToActiveContentScript = sendToContentScript;

/**
 * Raw `window.postMessage` relay between MAIN world and isolated content script.
 */
export function relay<TReq = unknown, TRes = unknown>(
  req: Pick<PlasmoMessageRequest<TReq>, "name" | "relayId" | "targetOrigin">,
  onMessage?: (payload: { name: string; relayId?: string | undefined; body?: TReq | undefined }) => Promise<TRes> | TRes,
  messagePort: RelayPort = globalThis.window,
): () => void {
  if (!messagePort || typeof messagePort.addEventListener !== "function") {
    return () => {};
  }
  const relayHandler = async (event: MessageEvent<unknown>) => {
    const data = relayData(event);
    if (!data || !isSameRelayOrigin(event, req) || data.relayed) return;
    if (data.name !== req.name) return;
    const backgroundResponse = await onMessage?.({
      name: req.name,
      relayId: req.relayId,
      body: data.body as TReq | undefined,
    });
    messagePort.postMessage(
      {
        name: req.name,
        relayId: req.relayId,
        instanceId: data.instanceId,
        body: backgroundResponse,
        relayed: true,
      },
      req.targetOrigin || "/",
    );
  };
  messagePort.addEventListener("message", relayHandler);
  return () => messagePort.removeEventListener("message", relayHandler);
}

/**
 * Relays `window.postMessage` requests for `req.name` to `sendToBackground` and posts the response back.
 */
export function relayMessage<TReq = unknown>(
  req: Pick<PlasmoMessageRequest<TReq>, "name" | "relayId" | "targetOrigin">,
  messagePort?: Pick<Window, "addEventListener" | "removeEventListener" | "postMessage">,
): () => void {
  return relay(req, (payload) => sendToBackground({ name: payload.name, body: payload.body }), messagePort);
}

/**
 * Sends a message from MAIN world through an active content-script `relayMessage` bridge.
 */
export function sendToBackgroundViaRelay<TReq = unknown, TRes = unknown>(
  req: PlasmoMessageRequest<TReq>,
  messagePort: RelayPort = globalThis.window,
): Promise<TRes> {
  if (!messagePort || typeof messagePort.postMessage !== "function") {
    return Promise.reject(new Error("[extkit/plasmo] sendToBackgroundViaRelay requires a window/MessagePort."));
  }
  return new Promise<TRes>((resolve) => {
    const instanceId = createRelayInstanceId();
    const ac = new AbortController();
    const onReply = (event: MessageEvent<unknown>) => {
      const data = relayData(event);
      if (data && isSameRelayOrigin(event, req) && data.relayed && data.instanceId === instanceId) {
        ac.abort();
        resolve(data.body as TRes);
      }
    };
    messagePort.addEventListener("message", onReply, { signal: ac.signal });
    messagePort.postMessage({ ...req, instanceId }, req.targetOrigin || "/");
  });
}

export const sendViaRelay = sendToBackgroundViaRelay;

const plasmoPortMap = new Map<string, PlasmoPort>();

export function getPort(name: string): PlasmoPort {
  const existing = plasmoPortMap.get(name);
  if (existing) return existing;
  const port = browser.runtime.connect({ name });
  plasmoPortMap.set(name, port);
  return port;
}

export function removePort(name: string): void {
  plasmoPortMap.delete(name);
}

export function listenPort<TRes = unknown>(
  name: string,
  handler: (msg: TRes) => Promise<void> | void,
  onReconnect?: () => void,
): PlasmoPortListenResult {
  const port = getPort(name);
  const reconnectHandler = () => {
    removePort(name);
    onReconnect?.();
  };
  port?.onMessage?.addListener?.(handler);
  port?.onDisconnect?.addListener?.(reconnectHandler);
  return {
    port,
    disconnect: () => {
      port?.onMessage?.removeListener?.(handler);
      port?.onDisconnect?.removeListener?.(reconnectHandler);
    },
  };
}

export function listenMessage<TReq = unknown, TRes = unknown>(
  handler: PlasmoMessageHandler<TReq, TRes>,
): () => void {
  const listener = (
    msg: { __plasmoMsg?: string; name?: string | undefined; body?: TReq | undefined } | undefined,
    sender: unknown,
    sendResponse: (res: TRes) => void,
  ) => {
    const name = msg?.__plasmoMsg ?? msg?.name;
    if (!msg || !name) return false;
    let replied = false;
    const res: PlasmoMessageResponse<TRes> = {
      send(data: TRes) {
        if (!replied) {
          replied = true;
          sendResponse(data);
        }
      },
    };
    Promise.resolve(handler({ name, body: msg.body, sender }, res)).catch(() => {});
    return true;
  };
  browser?.runtime?.onMessage?.addListener?.(listener);
  return () => {
    browser?.runtime?.onMessage?.removeListener?.(listener);
  };
}

export type PlasmoCSConfig = {
  matches?: string[] | undefined;
  exclude_matches?: string[];
  include_globs?: string[];
  exclude_globs?: string[];
  all_frames?: boolean;
  css?: string[];
  run_at?: "document_start" | "document_end" | "document_idle";
  world?: "ISOLATED" | "MAIN" | undefined;
};

export type PlasmoCSUIAnchor = {
  type: "inline" | "overlay";
  element: Element;
};

export type PlasmoCSUIProps = {
  anchor?: PlasmoCSUIAnchor | undefined;
};

export type PlasmoGetInlineAnchor = () =>
  | Element
  | { element: Element; insertPosition?: InsertPosition | undefined }
  | null
  | Promise<Element | { element: Element; insertPosition?: InsertPosition | undefined } | null>;

export type PlasmoGetInlineAnchorList = () =>
  | NodeListOf<Element>
  | Array<Element | { element: Element; insertPosition?: InsertPosition | undefined }>
  | Promise<NodeListOf<Element> | Array<Element | { element: Element; insertPosition?: InsertPosition | undefined }>>;

export type PlasmoGetOverlayAnchor = () =>
  | Element
  | null
  | Promise<Element | null>;

export type PlasmoGetOverlayAnchorList = () =>
  | NodeListOf<Element>
  | Element[]
  | Promise<NodeListOf<Element> | Element[]>;

export type PlasmoWatchOverlayAnchor = (updatePosition: () => void) => void | (() => void);

export type PlasmoGetShadowHostId = (anchor?: PlasmoCSUIAnchor) => string | Promise<string>;
export type PlasmoCreateShadowRoot = (shadowHost: HTMLElement) => ShadowRoot | Promise<ShadowRoot>;
export type PlasmoMountShadowHost = (input: {
  shadowHost: HTMLElement;
  anchor?: PlasmoCSUIAnchor | undefined;
  observer?: MutationObserver | null;
}) => void | Promise<void>;
export type PlasmoGetRootContainer = (input?: {
  anchor?: PlasmoCSUIAnchor | undefined;
}) => Element | null | Promise<Element | null>;
export type PlasmoGetStyle = (anchor?: PlasmoCSUIAnchor) => HTMLStyleElement | string | null;

export interface PlasmoCsuiModule {
  default?: unknown;
  config?: PlasmoCSConfig;
  getInlineAnchor?: PlasmoGetInlineAnchor;
  getInlineAnchorList?: PlasmoGetInlineAnchorList;
  getOverlayAnchor?: PlasmoGetOverlayAnchor;
  getOverlayAnchorList?: PlasmoGetOverlayAnchorList;
  watchOverlayAnchor?: PlasmoWatchOverlayAnchor;
  getShadowHostId?: PlasmoGetShadowHostId;
  createShadowRoot?: PlasmoCreateShadowRoot;
  mountShadowHost?: PlasmoMountShadowHost;
  getRootContainer?: PlasmoGetRootContainer;
  getStyle?: PlasmoGetStyle;
  render?: (input: {
    anchor?: PlasmoCSUIAnchor | undefined;
    createRootContainer?: () => Promise<Element>;
  }, InlineCSUIContainer?: unknown, OverlayCSUIContainer?: unknown) => void | Promise<void>;
}

/**
 * Mounts a Plasmo CSUI module (`contents/*.tsx`), supporting `getInlineAnchor(List)`,
 * `getOverlayAnchor(List)`, `watchOverlayAnchor`, `getStyle`, `getShadowHostId`,
 * `createShadowRoot`, `mountShadowHost`, `getRootContainer`, and custom `render`.
 */
export async function mountPlasmoCsui(
  mod: PlasmoCsuiModule,
  reactBridge: {
    // Method syntax on purpose: React's own, more specific signatures must stay assignable here.
    createElement(component: unknown, props?: unknown): unknown;
    createRoot(container: Element): { render(element: unknown): void; unmount?(): void };
  },
): Promise<() => void> {
  const cleanups: Array<() => void> = [];
  const mountedElements = new WeakSet<Element>();
  const Comp = mod.default;
  // A React or Svelte component is a function (a class in Svelte 4); a Vue component is an object.
  if (typeof Comp !== "function" && (typeof Comp !== "object" || Comp === null) && typeof mod.render !== "function") {
    return () => {};
  }

  const normalizeAnchor = (
    raw: Element | { element: Element; insertPosition?: InsertPosition | undefined } | null | undefined,
    type: "inline" | "overlay",
  ): { anchor: PlasmoCSUIAnchor; insertPosition?: InsertPosition | undefined } | undefined => {
    if (!raw) return undefined;
    const el = raw instanceof Element ? raw : raw.element;
    if (!(el instanceof Element)) return undefined;
    return {
      anchor: { type, element: el },
      insertPosition: raw instanceof Element ? undefined : raw.insertPosition,
    };
  };

  const resolveCssText = (anchor?: PlasmoCSUIAnchor): string | undefined => {
    if (typeof mod.getStyle !== "function") return undefined;
    const style = mod.getStyle(anchor);
    if (typeof style === "string") return style;
    return style?.textContent ?? undefined;
  };

  const mountOne = async (
    rawAnchor: Element | { element: Element; insertPosition?: InsertPosition | undefined } | null | undefined,
    type: "inline" | "overlay",
  ) => {
    const normalized = normalizeAnchor(rawAnchor, type);
    const anchor = normalized?.anchor;
    if (anchor && mountedElements.has(anchor.element)) return;
    if (anchor) mountedElements.add(anchor.element);

    const mountReact = (container: Element) => {
      if (typeof mod.render === "function") {
        void mod.render({
          anchor,
          createRootContainer: async () => container,
        });
        return;
      }
      const root = reactBridge.createRoot(container);
      root.render(reactBridge.createElement(Comp, anchor ? { anchor } : {}));
      cleanups.push(() => root.unmount?.());
    };

    if (typeof mod.getRootContainer === "function") {
      const customContainer = await mod.getRootContainer(anchor ? { anchor } : undefined);
      if (customContainer) {
        mountReact(customContainer);
        return;
      }
    }

    const hostId =
      typeof mod.getShadowHostId === "function"
        ? await mod.getShadowHostId(anchor)
        : "plasmo-csui";
    const host = document.createElement("plasmo-csui");
    if (hostId) host.id = String(hostId);

    const shadow =
      typeof mod.createShadowRoot === "function"
        ? await mod.createShadowRoot(host)
        : host.attachShadow({ mode: "open" });

    const cssText = resolveCssText(anchor);
    if (cssText) applyShadowCss(shadow, cssText);

    const container = document.createElement("div");
    container.id = "plasmo-shadow-container";
    shadow.appendChild(container);

    if (type === "overlay" && anchor) {
      host.style.position = "fixed";
      host.style.zIndex = "2147483647";
      const updatePosition = () => {
        const rect = anchor.element.getBoundingClientRect();
        host.style.top = `${rect.top}px`;
        host.style.left = `${rect.left}px`;
        host.style.width = `${rect.width}px`;
        host.style.height = `${rect.height}px`;
      };
      updatePosition();
      if (typeof mod.watchOverlayAnchor === "function") {
        const stopWatch = mod.watchOverlayAnchor(updatePosition);
        if (typeof stopWatch === "function") cleanups.push(stopWatch);
      } else {
        window.addEventListener("scroll", updatePosition, true);
        window.addEventListener("resize", updatePosition);
        cleanups.push(() => {
          window.removeEventListener("scroll", updatePosition, true);
          window.removeEventListener("resize", updatePosition);
        });
      }
    }

    if (typeof mod.mountShadowHost === "function") {
      await mod.mountShadowHost({ shadowHost: host, anchor });
    } else if (anchor) {
      anchor.element.insertAdjacentElement(normalized?.insertPosition ?? "afterend", host);
    } else {
      (document.body ?? document.documentElement)?.appendChild(host);
    }
    cleanups.push(() => host.remove());
    mountReact(container);
  };

  const sync = async () => {
    if (typeof mod.getInlineAnchorList === "function") {
      const list = Array.from((await mod.getInlineAnchorList()) ?? []);
      for (const item of list) await mountOne(item, "inline");
    } else if (typeof mod.getInlineAnchor === "function") {
      await mountOne(await mod.getInlineAnchor(), "inline");
    }
    if (typeof mod.getOverlayAnchorList === "function") {
      const list = Array.from((await mod.getOverlayAnchorList()) ?? []);
      for (const item of list) await mountOne(item, "overlay");
    } else if (typeof mod.getOverlayAnchor === "function") {
      await mountOne(await mod.getOverlayAnchor(), "overlay");
    }
    if (
      typeof mod.getInlineAnchorList !== "function" &&
      typeof mod.getInlineAnchor !== "function" &&
      typeof mod.getOverlayAnchorList !== "function" &&
      typeof mod.getOverlayAnchor !== "function"
    ) {
      await mountOne(null, "overlay");
    }
  };

  await sync();

  if (
    typeof MutationObserver !== "undefined" &&
    document.body &&
    (mod.getInlineAnchorList || mod.getInlineAnchor || mod.getOverlayAnchorList || mod.getOverlayAnchor)
  ) {
    let scheduled = false;
    const obs = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        void sync();
      });
    });
    obs.observe(document.body, { childList: true, subtree: true });
    cleanups.push(() => obs.disconnect());
  }

  return () => {
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch { /* ignore */ }
    }
  };
}

/**
 * Compatibility implementation of `@plasmohq/persistent`'s `PersistStorage`.
 */
export class PlasmoPersistentStorage extends PlasmoStorage {
  namespace: string;

  constructor(opts?: { area?: "local" | "sync" | "session" | "managed"; namespace?: string }) {
    super({ area: opts?.area ?? "local" });
    this.namespace = opts?.namespace ? `${opts.namespace}:` : "";
  }

  override get<T = unknown>(key: string): Promise<T | undefined> {
    return super.get<T>(`${this.namespace}${key}`);
  }

  override set<T = unknown>(key: string, value: T): Promise<void> {
    return super.set<T>(`${this.namespace}${key}`, value);
  }

  override remove(key: string): Promise<void> {
    return super.remove(`${this.namespace}${key}`);
  }
}

/**
 * Lightweight DOM element picker compatible with `@plasmohq/selector`.
 */
export function startElementSelector(
  onSelect: (element: Element) => void,
  opts?: { highlightOutline?: string },
): () => void {
  const doc = globalThis.document as Document | undefined;
  if (!doc) return () => {};
  const outlineStyle = opts?.highlightOutline ?? "2px solid #2563eb";
  let lastEl: HTMLElement | null = null;
  let prevOutline = "";

  const clearHighlight = () => {
    if (lastEl) {
      lastEl.style.outline = prevOutline;
      lastEl = null;
    }
  };

  const onMove = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || target === lastEl) return;
    clearHighlight();
    lastEl = target;
    prevOutline = target.style.outline;
    target.style.outline = outlineStyle;
  };

  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.target as Element | null;
    cleanup();
    if (target) onSelect(target);
  };

  const cleanup = () => {
    clearHighlight();
    doc.removeEventListener("mousemove", onMove, true);
    doc.removeEventListener("click", onClick, true);
  };

  doc.addEventListener("mousemove", onMove, true);
  doc.addEventListener("click", onClick, true);
  return cleanup;
}

/**
 * Requests optional host permissions (`@plasmohq/permission-ui` helper).
 */
export async function requestHostPermissions(origins: string[]): Promise<boolean> {
  if (!browser?.permissions?.request) return false;
  return Boolean(await browser.permissions.request({ origins }));
}

/**
 * Checks whether optional host permissions are granted (`@plasmohq/permission-ui` helper).
 */
export async function hasHostPermissions(origins: string[]): Promise<boolean> {
  if (!browser?.permissions?.contains) return false;
  return Boolean(await browser.permissions.contains({ origins }));
}

/**
 * Appends a cache-busting query parameter (`extra/cache-busting` helper).
 */
export function cacheBustUrl(url: string, token = Date.now().toString(36)): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_cb=${encodeURIComponent(token)}`;
}
