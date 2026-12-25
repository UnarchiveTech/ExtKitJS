import { applyShadowCss, splitShadowRootCss } from "./css";

/**
 * The slice of the WebExtension API this file touches. Every member is optional because availability differs by
 * browser, manifest version and permission; callers feature-detect before use.
 */
interface ExtensionApi {
  runtime?: {
    id?: string | undefined;
    getURL?(path: string): string;
    getContexts?(filter: { contextTypes: string[] }): Promise<unknown[]>;
    getPlatformInfo?(): unknown;
  };
  scripting?: {
    registerContentScripts?(scripts: unknown[]): Promise<unknown>;
    getRegisteredContentScripts?(filter: { ids: string[] }): Promise<unknown[]>;
    updateContentScripts?(scripts: unknown[]): Promise<unknown>;
  };
  offscreen?: { createDocument?(options: unknown): Promise<unknown> };
  userScripts?: {
    register?(scripts: unknown[]): Promise<unknown>;
    execute?(options: unknown): Promise<UserScriptExecution[] | undefined>;
  };
  sidePanel?: { open?(target: Record<string, number>): Promise<void> | void };
  sidebarAction?: { open?(): Promise<void> | void };
  tabs?: { create?(properties: { url: string }): Promise<unknown> };
  alarms?: {
    create?(name: string, info: { periodInMinutes: number }): unknown;
    clear?(name: string): unknown;
    onAlarm?: {
      addListener(cb: (alarm: { name?: string | undefined }) => void): void;
      removeListener?(cb: (alarm: { name?: string | undefined }) => void): void;
    };
  };
}

/** Globals this file reads or sets on `globalThis`; `browser`/`chrome` exist only inside an extension. */
const extkitGlobals = globalThis as unknown as {
  browser?: ExtensionApi | undefined;
  chrome?: ExtensionApi | undefined;
  location?: { pathname?: string };
  __extkitShadowHosts?: Map<string, () => void>;
  __extkitAppConfig?: unknown;
};

/** `browser` (promise-based) wins over `chrome` unless the caller needs Chrome's namespace first. */
const extensionApi = (preferChrome = false): ExtensionApi | undefined =>
  preferChrome ? (extkitGlobals.chrome ?? extkitGlobals.browser) : (extkitGlobals.browser ?? extkitGlobals.chrome);

export interface BackgroundDefinition {
  main: () => void | Promise<void>;
}

export interface ContentScriptContext {
  readonly isInvalid: boolean;
  readonly isValid: boolean;
  readonly signal: AbortSignal;
  onInvalidated: (cb: () => void) => () => void;
  setTimeout: (cb: () => void, ms?: number) => ReturnType<typeof globalThis.setTimeout>;
  setInterval: (cb: () => void, ms?: number) => ReturnType<typeof globalThis.setInterval>;
  requestAnimationFrame: (cb: FrameRequestCallback) => number;
  addEventListener: <T extends EventTarget>(
    target: T,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  invalidate: () => void;
}

export interface ContentScriptDefinition {
  matches: string[];
  excludeMatches?: string[];
  includeGlobs?: string[];
  excludeGlobs?: string[];
  runAt?: "document_start" | "document_end" | "document_idle" | undefined;
  allFrames?: boolean | undefined;
  world?: "ISOLATED" | "MAIN" | undefined;
  registration?: "manifest" | "runtime" | undefined;
  matchAboutBlank?: boolean;
  matchOriginAsFallback?: boolean;
  cssInjectionMode?: "manifest" | "ui" | "manual" | undefined;
  main: (ctx: ContentScriptContext) => void | Promise<void>;
}

export interface UnlistedScriptDefinition {
  main: () => void | Promise<void>;
}

export interface InjectScriptOptions {
  keepInDom?: boolean;
}

export interface ShadowRootUiOptions {
  name: string;
  css?: string;
  mode?: "open" | "closed" | undefined;
  anchor?: string | Element | (() => Element | null | undefined);
  position?: "inline" | "overlay";
  /** Watch the DOM via MutationObserver and auto-mount/unmount as the anchor appears or disappears in SPAs. */
  watch?: boolean | Element;
  /** Convert `rem` units in Shadow DOM CSS to `px` using this base (default `16`); pass `false` to preserve `rem`. */
  remBasePx?: number | false;
  onMount: (container: HTMLElement, shadow: ShadowRoot, host: HTMLElement) => void | Promise<void>;
  onRemove?: () => void;
}

export interface ShadowRootUi {
  mount: () => void;
  remove: () => void;
  shadow: ShadowRoot;
  host: HTMLElement;
}

/**
 * Creates a WXT-compatible `ContentScriptContext` with `isInvalid`, `signal`,
 * `onInvalidated()`, and auto-cleaned timers/event listeners.
 */
export function createContentScriptContext(): ContentScriptContext {
  const controller = new AbortController();
  const callbacks = new Set<() => void>();
  let invalidated = false;

  const checkRuntimeInvalid = (): boolean => {
    if (invalidated || controller.signal.aborted) return true;
    const rt = extkitGlobals.browser?.runtime ?? extkitGlobals.chrome?.runtime;
    if (rt && typeof rt.getURL === "function" && !rt.id) return true;
    return false;
  };

  const invalidate = () => {
    if (invalidated) return;
    invalidated = true;
    if (!controller.signal.aborted) controller.abort();
    for (const cb of [...callbacks]) {
      try {
        cb();
      } catch { /* ignore */ }
    }
    callbacks.clear();
  };

  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("__extkit_cs_cleanup", () => invalidate(), {
      once: true,
      signal: controller.signal,
    });
  }

  return {
    get isInvalid() {
      return checkRuntimeInvalid();
    },
    get isValid() {
      return !checkRuntimeInvalid();
    },
    get signal() {
      return controller.signal;
    },
    onInvalidated(cb) {
      if (checkRuntimeInvalid()) {
        cb();
        return () => {};
      }
      callbacks.add(cb);
      return () => callbacks.delete(cb);
    },
    setTimeout(cb, ms) {
      const unsub = () => globalThis.clearTimeout(id);
      const id = globalThis.setTimeout(() => {
        callbacks.delete(unsub);
        if (!checkRuntimeInvalid()) cb();
      }, ms);
      callbacks.add(unsub);
      return id;
    },
    setInterval(cb, ms) {
      const id = globalThis.setInterval(() => {
        if (checkRuntimeInvalid()) {
          globalThis.clearInterval(id);
          return;
        }
        cb();
      }, ms);
      const unsub = () => globalThis.clearInterval(id);
      callbacks.add(unsub);
      return id;
    },
    requestAnimationFrame(cb) {
      const raf = globalThis.requestAnimationFrame ?? ((fn: FrameRequestCallback) => globalThis.setTimeout(() => fn(performance.now()), 16) as unknown as number);
      const cancel = globalThis.cancelAnimationFrame ?? ((id: number) => globalThis.clearTimeout(id as unknown as ReturnType<typeof globalThis.setTimeout>));
      const unsub = () => cancel(id);
      const id = raf((ts) => {
        callbacks.delete(unsub);
        if (!checkRuntimeInvalid()) cb(ts);
      });
      callbacks.add(unsub);
      return id;
    },
    addEventListener(target, type, listener, opts) {
      if (type === "wxt:locationchange" && typeof globalThis.window !== "undefined") {
        const win = globalThis.window as Window & { __extkitLocationWatcherInstalled?: boolean };
        if (!win.__extkitLocationWatcherInstalled) {
          win.__extkitLocationWatcherInstalled = true;
          let lastHref = globalThis.location?.href ?? "";
          const emitChange = () => {
            const nextHref = globalThis.location?.href ?? "";
            if (!nextHref || nextHref === lastHref) return;
            const oldUrl = new URL(lastHref);
            const newUrl = new URL(nextHref);
            lastHref = nextHref;
            // WXT exposes the URLs as properties of the event itself as well as in `detail`.
            const ev = Object.assign(new CustomEvent("wxt:locationchange", { detail: { newUrl, oldUrl } }), { newUrl, oldUrl });
            win.dispatchEvent(ev);
          };
          for (const method of ["pushState", "replaceState"] as const) {
            const orig = globalThis.history?.[method];
            if (typeof orig === "function") {
              globalThis.history[method] = function (...args: Parameters<typeof orig>) {
                const res = orig.apply(this, args);
                emitChange();
                return res;
              };
            }
          }
          win.addEventListener("popstate", emitChange);
          win.addEventListener("hashchange", emitChange);
        }
      }
      const userSignal = typeof opts === "object" && opts !== null ? opts.signal : undefined;
      let effectiveSignal = controller.signal;
      if (userSignal) {
        const abortAny = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
        if (typeof abortAny === "function") {
          effectiveSignal = abortAny.call(AbortSignal, [controller.signal, userSignal]);
        } else {
          const combined = new AbortController();
          const abortCombined = () => combined.abort();
          if (controller.signal.aborted || userSignal.aborted) combined.abort();
          else {
            controller.signal.addEventListener("abort", abortCombined, { once: true });
            userSignal.addEventListener("abort", abortCombined, { once: true });
          }
          effectiveSignal = combined.signal;
        }
      }
      const mergedOpts =
        typeof opts === "object" && opts !== null
          ? { ...opts, signal: effectiveSignal }
          : { capture: Boolean(opts), signal: effectiveSignal };
      target.addEventListener(type, listener, mergedOpts);
    },
    invalidate,
  };
}

/**
 * Entrypoints run `main()` when their file loads in the extension, but not under a test runner: a test that imports an
 * entrypoint file gets the definition back (as with WXT) and calls `main()` itself. Bun, Vitest and Jest set
 * `NODE_ENV=test`; a build replaces `process.env.NODE_ENV`, and a browser has no `process`, so the extension always runs it.
 */
function shouldRunEntrypoint(): boolean {
  return !(typeof process !== "undefined" && process.env?.["NODE_ENV"] === "test");
}

export function defineBackground(mainOrDef: (() => void | Promise<void>) | BackgroundDefinition) {
  const fn = typeof mainOrDef === "function" ? mainOrDef : mainOrDef.main;
  if (shouldRunEntrypoint()) fn();
  return mainOrDef;
}

export function defineContentScript(def: ContentScriptDefinition) {
  if (shouldRunEntrypoint()) def.main(createContentScriptContext());
  return def;
}

export function defineUnlistedScript(mainOrDef: (() => void | Promise<void>) | UnlistedScriptDefinition) {
  const fn = typeof mainOrDef === "function" ? mainOrDef : mainOrDef.main;
  if (shouldRunEntrypoint()) fn();
  return mainOrDef;
}

/**
 * Injects an unlisted page-world script (`web_accessible_resources`) into the current document.
 */
export async function injectScript(
  path: string,
  options: InjectScriptOptions = {},
): Promise<{ script: HTMLScriptElement }> {
  const api = extensionApi();
  const normalized = path.startsWith("/") ? path.slice(1) : path;
  const src = api?.runtime?.getURL ? api.runtime.getURL(normalized) : `/${normalized}`;
  const script = document.createElement("script");
  script.src = src;
  return await new Promise<{ script: HTMLScriptElement }>((resolve, reject) => {
    script.onload = () => {
      if (!options.keepInDom) script.remove();
      resolve({ script });
    };
    script.onerror = (err) => {
      if (!options.keepInDom) script.remove();
      reject(err instanceof Error ? err : new Error(`Failed to inject script: ${src}`));
    };
    (document.head ?? document.documentElement).appendChild(script);
  });
}

/**
 * Creates an isolated Shadow DOM container for content script UIs.
 * Automatically injects `css` into the shadow root so host page styles don't leak.
 */
export function createShadowRootUi(options: ShadowRootUiOptions): ShadowRootUi;
export function createShadowRootUi(
  ctx: ContentScriptContext,
  options: ShadowRootUiOptions,
): Promise<ShadowRootUi>;
export function createShadowRootUi(
  optionsOrCtx: ShadowRootUiOptions | ContentScriptContext,
  maybeOptions?: ShadowRootUiOptions,
): ShadowRootUi | Promise<ShadowRootUi> {
  const hasCtx =
    maybeOptions !== undefined &&
    typeof (optionsOrCtx as ContentScriptContext)?.onInvalidated === "function";
  const ctx = hasCtx ? (optionsOrCtx as ContentScriptContext) : undefined;
  const options = hasCtx ? maybeOptions! : (optionsOrCtx as ShadowRootUiOptions);
  const host = document.createElement(options.name);
  if (options.position === "overlay") {
    host.style.position = "fixed";
    host.style.zIndex = "2147483647";
    host.style.top = "0";
    host.style.left = "0";
  }

  const shadow = host.attachShadow({ mode: options.mode ?? "open" });

  // The page-level part of the CSS (such as @font-face) is added on every mount and removed with the UI, so a UI that is
  // removed and mounted again keeps its fonts.
  let documentStyle: HTMLStyleElement | undefined;
  let documentCssText = "";
  if (options.css) {
    const remBasePx = options.remBasePx === undefined ? 16 : options.remBasePx;
    const { documentCss, shadowCss } = splitShadowRootCss(options.css, { remBasePx });
    documentCssText = documentCss ?? "";
    if (shadowCss) applyShadowCss(shadow, shadowCss);
  }
  const ensureDocumentStyle = () => {
    if (!documentCssText || documentStyle?.isConnected || typeof document === "undefined" || !document.head) return;
    documentStyle = document.createElement("style");
    documentStyle.dataset.extkitShadowHost = options.name;
    documentStyle.textContent = documentCssText;
    document.head.appendChild(documentStyle);
  };
  ensureDocumentStyle();

  const container = document.createElement("div");
  shadow.appendChild(container);

  let observer: MutationObserver | undefined;
  let mounted = false;

  const resolveAnchor = (): Element | null => {
    if (typeof options.anchor === "function") return options.anchor() ?? null;
    if (typeof options.anchor === "string") return document.querySelector(options.anchor);
    return options.anchor ?? document.body;
  };

  const attachToAnchor = (target: Element) => {
    if (mounted && host.parentElement === target) return;
    if (mounted) detach();
    target.appendChild(host);
    mounted = true;
    void Promise.resolve(options.onMount(container, shadow, host));
  };

  const detach = () => {
    if (!mounted) return;
    mounted = false;
    options.onRemove?.();
    host.remove();
  };

  const remove = () => {
    observer?.disconnect();
    observer = undefined;
    detach();
    documentStyle?.remove();
    documentStyle = undefined;
    const registry = extkitGlobals.__extkitShadowHosts;
    if (registry?.get(options.name) === remove) {
      registry.delete(options.name);
    }
  };

  const mount = () => {
    // A content script whose extension was reloaded must not put UI back on the page.
    if (ctx?.isInvalid) return;
    // Clean up any previous Shadow DOM host with the same name during dev hot-swaps
    const registry = (extkitGlobals.__extkitShadowHosts ??= new Map<string, () => void>());
    registry.get(options.name)?.();
    registry.set(options.name, remove);
    ensureDocumentStyle();

    const target = resolveAnchor();
    if (target) {
      attachToAnchor(target);
    } else if (!options.watch) {
      console.warn(
        `[extkit/createShadowRootUi] Anchor "${typeof options.anchor === "string" ? options.anchor : "body"}" not found; "${options.name}" was not mounted.`,
      );
      return;
    }

    if (options.watch && typeof MutationObserver !== "undefined" && !observer) {
      const observeRoot =
        typeof Element !== "undefined" && options.watch instanceof Element
          ? options.watch
          : document.documentElement ?? document.body;
      if (observeRoot) {
        observer = new MutationObserver(() => {
          const next = resolveAnchor();
          if (next && (!mounted || !host.isConnected)) {
            attachToAnchor(next);
          } else if (!next && mounted) {
            detach();
          }
        });
        observer.observe(observeRoot, { childList: true, subtree: true });
      }
    }
  };

  const ui: ShadowRootUi = { mount, remove, shadow, host };
  if (ctx) {
    ctx.onInvalidated(remove);
    return Promise.resolve(ui);
  }
  return ui;
}

export interface RuntimeContentScriptOptions {
  id: string;
  matches: string[];
  js: string[];
  css?: string[];
  runAt?: "document_start" | "document_end" | "document_idle" | undefined;
  world?: "ISOLATED" | "MAIN" | undefined;
  allFrames?: boolean | undefined;
  persistAcrossSessions?: boolean;
}

export async function registerRuntimeContentScript(
  options: RuntimeContentScriptOptions,
): Promise<void> {
  const chromeApi = extensionApi(true);
  const scripting = chromeApi?.scripting;
  if (!scripting?.registerContentScripts) return;
  if (scripting.getRegisteredContentScripts && scripting.updateContentScripts) {
    const existing = await scripting.getRegisteredContentScripts({ ids: [options.id] }).catch(() => []);
    if (Array.isArray(existing) && existing.length > 0) {
      await scripting.updateContentScripts([options]);
      return;
    }
  }
  await scripting.registerContentScripts([options]);
}

export interface DeclarativeNetRule {
  id: number;
  priority?: number;
  action: {
    type: "block" | "allow" | "redirect" | "modifyHeaders" | "upgradeScheme" | "allowAllRequests";
    redirect?: { url?: string; regexSubstitution?: string };
  };
  condition: {
    urlFilter?: string;
    regexFilter?: string;
    resourceTypes?: string[];
    domains?: string[];
  };
}

export function defineNetRules(rules: DeclarativeNetRule[]): DeclarativeNetRule[] {
  return rules;
}

export function defineAppConfig<T extends Record<string, unknown>>(config: T): T {
  extkitGlobals.__extkitAppConfig = config;
  return config;
}

export function useAppConfig<T extends Record<string, unknown> = Record<string, unknown>>(): T {
  return (extkitGlobals.__extkitAppConfig ?? {}) as T;
}

export interface OffscreenDocumentOptions {
  url: string;
  reasons: string[];
  justification: string;
}

/**
 * Creates an MV3 offscreen document only if one is not already active (`runtime.getContexts`).
 */
export async function ensureOffscreenDocument(
  options: OffscreenDocumentOptions,
): Promise<{ created: boolean }> {
  const api = extensionApi();
  if (api?.runtime?.getContexts) {
    const existing = await api.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
    });
    if (Array.isArray(existing) && existing.length > 0) {
      return { created: false };
    }
  }
  if (api?.offscreen?.createDocument) {
    await api.offscreen.createDocument(options);
    return { created: true };
  }
  return { created: false };
}

export interface UserScriptOptions {
  id: string;
  matches: string[];
  js: Array<{ code?: string; file?: string }>;
  world?: "USER_SCRIPT" | "MAIN" | undefined;
  runAt?: "document_start" | "document_end" | "document_idle" | undefined;
  allFrames?: boolean | undefined;
}

/**
 * Registers a script via MV3 `browser.userScripts` / `chrome.userScripts`.
 */
export async function registerUserScript(options: UserScriptOptions): Promise<boolean> {
  const api = extensionApi();
  if (api?.userScripts?.register) {
    await api.userScripts.register([options]);
    return true;
  }
  return false;
}

export interface ExecuteUserScriptOptions {
  target: {
    tabId: number;
    allFrames?: boolean | undefined;
    frameIds?: number[];
    /** Stable document ids (Firefox 153+); cannot be combined with `frameIds`. */
    documentIds?: string[];
  };
  js: Array<{ code?: string; file?: string }>;
  world?: "USER_SCRIPT" | "MAIN" | undefined;
  /** Name of an isolated user-script world; only valid for `USER_SCRIPT`. */
  worldId?: string;
  injectImmediately?: boolean;
}

/** One entry of what `userScripts.execute` resolves to: a frame's result or its error, never both. */
export interface UserScriptExecution {
  documentId?: string;
  frameId?: number;
  result?: string;
  error?: string;
}

/**
 * Executes a script on-demand via MV3 `browser.userScripts.execute` / `chrome.userScripts.execute` (Firefox 153+).
 * Resolves to one entry per frame, each with a `result` or an `error`; `[]` when the browser has no such API. On
 * Firefox `userScripts` is an optional-only permission: declare it in `optional_permissions` and request it with
 * `permissions.request()` before calling this.
 */
export async function executeUserScript(options: ExecuteUserScriptOptions): Promise<UserScriptExecution[]> {
  const api = extensionApi();
  if (api?.userScripts?.execute) {
    return (await api.userScripts.execute(options)) ?? [];
  }
  return [];
}

export interface OpenSidePanelOptions {
  tabId?: number;
  windowId?: number;
  fallbackUrl?: string;
}

/**
 * Opens the extension side panel synchronously inside a user gesture (`chrome.sidePanel.open`),
 * falling back to Firefox `browser.sidebarAction.open` or `tabs.create({ url: fallbackUrl })`.
 */
export function openSidePanel(options: OpenSidePanelOptions = {}): Promise<void> {
  const api = extensionApi();
  if (api?.sidePanel?.open) {
    const target: Record<string, number> = {};
    if (options.tabId !== undefined) target.tabId = options.tabId;
    if (options.windowId !== undefined) target.windowId = options.windowId;
    return Promise.resolve(api.sidePanel.open(target));
  }
  if (api?.sidebarAction?.open) {
    return Promise.resolve(api.sidebarAction.open());
  }
  if (options.fallbackUrl && api?.tabs?.create) {
    return Promise.resolve(api.tabs.create({ url: options.fallbackUrl })).then(() => {});
  }
  return Promise.resolve();
}

export interface KeepAliveOptions {
  /** Alarm period in minutes (default: `0.4` / ~24s) */
  intervalMinutes?: number;
  /** Custom alarm name (default: `"__extkit_keep_alive"`) */
  alarmName?: string;
}

/**
 * Keeps an MV3 service worker active during long-running tasks using `alarms`
 * (or `setInterval` fallback) and returns a `stop()` cleanup function.
 */
export function keepAlive(options: KeepAliveOptions = {}): () => void {
  const api = extensionApi();
  const intervalMinutes = options.intervalMinutes ?? 0.4;
  const alarmName = options.alarmName ?? "__extkit_keep_alive";
  let stopped = false;

  const ping = () => {
    try {
      void api?.runtime?.getPlatformInfo?.();
    } catch { /* ignore */ }
  };

  if (api?.alarms?.create && api?.alarms?.onAlarm) {
    const onAlarm = (alarm: { name?: string | undefined }) => {
      if (!stopped && alarm?.name === alarmName) ping();
    };
    api.alarms.onAlarm.addListener(onAlarm);
    try {
      api.alarms.create(alarmName, { periodInMinutes: intervalMinutes });
    } catch { /* ignore */ }
    return () => {
      if (stopped) return;
      stopped = true;
      api.alarms?.onAlarm?.removeListener?.(onAlarm);
      void api.alarms?.clear?.(alarmName);
    };
  }

  const timer = globalThis.setInterval(ping, Math.max(1000, Math.round(intervalMinutes * 60_000)));
  return () => {
    if (stopped) return;
    stopped = true;
    globalThis.clearInterval(timer);
  };
}

export interface IntegratedUiOptions<T = unknown> {
  position?: "inline" | "overlay" | "modal";
  anchor?: string | Element | (() => Element | null | undefined);
  append?: "last" | "first" | "replace" | "before" | "after";
  tag?: string;
  onMount: (container: HTMLElement, wrapper: HTMLElement) => T;
  onRemove?: (mounted: T | undefined) => void;
}

export interface IntegratedUi<T = unknown> {
  wrapper: HTMLElement;
  mounted: T | undefined;
  mount: () => void;
  remove: () => void;
}

function resolveAnchorElement(anchor?: IntegratedUiOptions["anchor"]): Element | null {
  if (typeof anchor === "function") return anchor() ?? null;
  if (typeof anchor === "string") return globalThis.document?.querySelector(anchor) ?? null;
  if (anchor && typeof anchor === "object") return anchor;
  return globalThis.document?.body ?? globalThis.document?.documentElement ?? null;
}

function attachUiWrapper(
  wrapper: HTMLElement,
  anchorEl: Element,
  append: IntegratedUiOptions["append"] = "last",
): void {
  if (append === "first") anchorEl.prepend(wrapper);
  else if (append === "before") anchorEl.before(wrapper);
  else if (append === "after") anchorEl.after(wrapper);
  else if (append === "replace") anchorEl.replaceChildren(wrapper);
  else anchorEl.append(wrapper);
}

/**
 * Mounts an integrated (non-shadow) content-script UI container directly into the host page DOM.
 */
export function createIntegratedUi<T = unknown>(
  ctx: ContentScriptContext,
  options: IntegratedUiOptions<T>,
): IntegratedUi<T> {
  const doc = globalThis.document;
  if (!doc) throw new Error("[extkit] createIntegratedUi requires a DOM document.");

  const wrapper = doc.createElement(options.tag ?? "div");
  if (options.position === "overlay") {
    wrapper.style.position = "fixed";
    wrapper.style.top = "0";
    wrapper.style.left = "0";
    wrapper.style.zIndex = "2147483647";
  } else if (options.position === "modal") {
    wrapper.style.position = "fixed";
    wrapper.style.inset = "0";
    wrapper.style.zIndex = "2147483647";
  }

  let mounted: T | undefined;
  let isMounted = false;

  const remove = () => {
    if (!isMounted) return;
    isMounted = false;
    try {
      options.onRemove?.(mounted);
    } finally {
      wrapper.remove();
      mounted = undefined;
    }
  };

  const mount = () => {
    if (isMounted || ctx.isInvalid) return;
    const anchorEl = resolveAnchorElement(options.anchor);
    if (!anchorEl) return;
    attachUiWrapper(wrapper, anchorEl, options.append);
    isMounted = true;
    mounted = options.onMount(wrapper, wrapper);
  };

  ctx.onInvalidated(remove);
  return { wrapper, get mounted() { return mounted; }, mount, remove };
}

export interface IframeUiOptions {
  page: string;
  position?: "inline" | "overlay" | "modal";
  anchor?: string | Element | (() => Element | null | undefined);
  append?: "last" | "first" | "replace" | "before" | "after";
  onMount?: (wrapper: HTMLElement, iframe: HTMLIFrameElement) => void;
  onRemove?: () => void;
}

export interface IframeUi {
  wrapper: HTMLElement;
  iframe: HTMLIFrameElement;
  mount: () => void;
  remove: () => void;
}

/**
 * Mounts an isolated extension page (`chrome.runtime.getURL(page)`) inside an `<iframe>`.
 */
export function createIframeUi(
  ctx: ContentScriptContext,
  options: IframeUiOptions,
): IframeUi {
  const doc = globalThis.document;
  if (!doc) throw new Error("[extkit] createIframeUi requires a DOM document.");

  const api = extensionApi();
  const src = api?.runtime?.getURL ? api.runtime.getURL(options.page) : options.page;
  const wrapper = doc.createElement("div");
  const iframe = doc.createElement("iframe");
  iframe.src = src;
  iframe.style.border = "none";
  if (options.position === "overlay" || options.position === "modal") {
    wrapper.style.position = "fixed";
    wrapper.style.zIndex = "2147483647";
    if (options.position === "modal") wrapper.style.inset = "0";
  }
  wrapper.appendChild(iframe);

  let isMounted = false;
  const remove = () => {
    if (!isMounted) return;
    isMounted = false;
    try {
      options.onRemove?.();
    } finally {
      wrapper.remove();
    }
  };
  const mount = () => {
    if (isMounted || ctx.isInvalid) return;
    const anchorEl = resolveAnchorElement(options.anchor);
    if (!anchorEl) return;
    attachUiWrapper(wrapper, anchorEl, options.append);
    isMounted = true;
    options.onMount?.(wrapper, iframe);
  };

  ctx.onInvalidated(remove);
  return { wrapper, iframe, mount, remove };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * WXT-compatible browser extension URL `MatchPattern` matcher.
 */
export class MatchPattern {
  readonly raw: string;
  private readonly isAll: boolean;
  private readonly schemeRe?: RegExp;
  private readonly hostPattern?: string;
  private readonly pathRe?: RegExp;

  constructor(pattern: string) {
    this.raw = pattern;
    if (pattern === "<all_urls>") {
      this.isAll = true;
      return;
    }
    this.isAll = false;
    const match = /^(\*|https?|ftp|file):\/\/([^/]*)(\/.*)$/.exec(pattern);
    if (!match) {
      throw new Error(`Invalid MatchPattern: "${pattern}"`);
    }
    const [, scheme, host, pathPart] = match;
    this.schemeRe = scheme === "*" ? /^(https?)$/ : new RegExp(`^${escapeRegExp(scheme!)}$`);
    this.hostPattern = host!;
    this.pathRe = new RegExp(`^${escapeRegExp(pathPart!).replace(/\\\*/g, ".*")}$`);
  }

  includes(url: string | URL): boolean {
    let parsed: URL;
    try {
      parsed = typeof url === "string" ? new URL(url) : url;
    } catch {
      return false;
    }
    const scheme = parsed.protocol.replace(/:$/, "");
    if (this.isAll) {
      return scheme === "http" || scheme === "https" || scheme === "ftp" || scheme === "file";
    }
    if (!this.schemeRe?.test(scheme)) return false;

    const host = parsed.hostname;
    if (this.hostPattern === "*") {
      // matches any host
    } else if (this.hostPattern?.startsWith("*.")) {
      const base = this.hostPattern.slice(2);
      if (host !== base && !host.endsWith(`.${base}`)) return false;
    } else if (host !== this.hostPattern) {
      return false;
    }

    const fullPath = `${parsed.pathname}${parsed.search}`;
    return Boolean(this.pathRe?.test(fullPath));
  }

  toString(): string {
    return this.raw;
  }
}

export function defineWxtPlugin<T extends () => void | Promise<void>>(setup: T): T {
  return setup;
}

export function getEntrypoint(): string | undefined {
  const fromEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.ENTRYPOINT;
  if (fromEnv) return fromEnv;
  const pathname = extkitGlobals.location?.pathname;
  if (!pathname) return undefined;
  return pathname.split("/").pop()?.replace(/\.html$/, "") || undefined;
}

