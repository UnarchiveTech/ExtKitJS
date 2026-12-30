// The fake extension API behind `extkit preview --fake-api` and `fakeBrowser` (extkitjs/testing): one implementation, so the
// two answer the same way. `previewApiMain` builds a `chrome`/`browser` stand-in from the options and a small description of
// the page it runs in (`PreviewEnv`); in a preview that is the browser page, in a test it is an in-memory one.
//
// `previewApiMain` is also sent to preview pages as text (`Function.prototype.toString`), so it must not use anything from
// outside its own body.

type MessageTable = Record<string, { message?: string; placeholders?: Record<string, { content?: string }> }>;

export interface PreviewApiOptions {
  manifest: Record<string, unknown>;
  /** Every language of `_locales`, by code (`de`, `pt_BR`). */
  locales: Record<string, MessageTable>;
  /** The manifest's `default_locale`: the language a message falls back to. */
  defaultLocale: string;
  /** The language shown at first. */
  locale: string;
  /** Storage that a page starts with, by area. */
  seed: Partial<Record<"local" | "sync" | "session" | "managed", Record<string, unknown>>>;
  /** What `runtime.sendMessage` answers when no other open page does, by the message's `type` (or `action`, `command`, `name`, `kind`, `cmd`); `"*"` answers any other. */
  messageMocks: Record<string, unknown>;
  /** The extension's id (default: a fixed one). */
  extensionId?: string;
  /**
   * Who a message reaches. `"pages"` (the preview): the listeners of the other open pages, as in the browser. `"self"` (the
   * fake browser in a unit test, where there is one context): the listeners of this one, answered at once.
   */
  messaging?: "pages" | "self";
  /** Used in console messages. */
  product?: "preview" | "fakeBrowser";
  /** `--background`: the built background script runs in a hidden page of the preview, and this is its address. */
  background?: { pagePath: string };
}

// ---------------------------------------------------------------------------------------------------------------------
// The stand-in. Everything below `previewApiMain`'s opening brace runs in the page.

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
interface ChannelLike {
  postMessage(data: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

/** What the stand-in needs from the page. In the page this is the page itself; tests hand in stand-ins. */
export interface PreviewEnv {
  location: { origin: string; href: string; search: string; pathname?: string; reload(): void; assign(url: string): void };
  localStorage: StorageLike;
  sessionStorage: StorageLike;
  addEventListener(type: string, fn: (event: { key?: string | null; oldValue?: string | null; newValue?: string | null }) => void): void;
  BroadcastChannel?: (new (name: string) => ChannelLike) | undefined;
  document: { title: string };
  navigator?: { platform?: string; language?: string } | undefined;
  open(url: string, target?: string): unknown;
  close(): void;
  console: { warn(...args: unknown[]): void; info(...args: unknown[]): void; error(...args: unknown[]): void };
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  define(name: string, value: unknown): void;
  /** Preview only: keeps the background page running in this page while it is the first of the open pages (see `--background`). */
  hostBackground?(url: string): { window(): unknown } | undefined;
  /** Preview only: runs a script file of the extension in this page (for `scripting.executeScript({ files })`). Rejects when it cannot be loaded. */
  loadScript?(url: string): Promise<void>;
}

/** Builds the stand-in. Runs in the page. */
export function previewApiMain(OPTIONS: PreviewApiOptions, env: PreviewEnv) {
  type Json = Record<string, unknown>;
  type AnyFn = (...args: unknown[]) => unknown;
  const PREFIX = "extkit-preview:";
  const EXTENSION_ID = OPTIONS.extensionId ?? "extkitpreviewextensionidabcdefghij".slice(0, 32);
  const selfMessaging = OPTIONS.messaging === "self";
  const AREAS = ["local", "sync", "session", "managed"] as const;
  type Area = (typeof AREAS)[number];
  const LIMITS: Record<Area, { QUOTA_BYTES: number; QUOTA_BYTES_PER_ITEM?: number; MAX_ITEMS?: number }> = {
    local: { QUOTA_BYTES: 10485760 },
    sync: { QUOTA_BYTES: 102400, QUOTA_BYTES_PER_ITEM: 8192, MAX_ITEMS: 512 },
    session: { QUOTA_BYTES: 10485760 },
    managed: { QUOTA_BYTES: 0 },
  };

  const search = new URLSearchParams(env.location.search);
  const reset = search.has("extkit-reset");
  const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));
  const nextTick = (fn: () => void) => void Promise.resolve().then(fn);

  // --- what the page called, and the state it left -------------------------------------------------------------------
  const calls: Array<{ api: string; args: unknown[]; at: number }> = [];
  const warned = new Set<string>();
  const warn = (name: string) => {
    if (warned.has(name)) return;
    warned.add(name);
    env.console.warn(
      OPTIONS.product === "fakeBrowser"
        ? `[extkit fakeBrowser] ${name} is not simulated, so it does nothing and answers undefined.`
        : `[extkit preview] ${name} is not simulated here, so it does nothing and answers undefined. See the 'extkit preview' docs for what is.`,
    );
  };

  // --- events ------------------------------------------------------------------------------------------------------------
  const eventSets: Array<Set<AnyFn>> = [];
  const makeEvent = () => {
    const fns = new Set<AnyFn>();
    eventSets.push(fns);
    return {
      addListener: (fn: AnyFn) => void fns.add(fn),
      removeListener: (fn: AnyFn) => void fns.delete(fn),
      hasListener: (fn: AnyFn) => fns.has(fn),
      hasListeners: () => fns.size > 0,
      fire: (...args: unknown[]) => {
        for (const fn of [...fns]) {
          try {
            fn(...args);
          } catch (err) {
            env.console.error(err);
          }
        }
      },
    };
  };

  // --- Promise or callback, like the extension API --------------------------------------------------------------------
  const runtime: Json = { id: EXTENSION_ID, lastError: undefined };
  const setLastError = (message: string | undefined) => {
    runtime.lastError = message === undefined ? undefined : { message };
  };
  /** Answers with a Promise, or with the callback when the last argument is one (then `runtime.lastError` is set while it runs). */
  const respond = (args: unknown[], work: () => unknown): unknown => {
    const last = args[args.length - 1];
    const cb = typeof last === "function" ? (last as AnyFn) : undefined;
    const promise = new Promise<unknown>((resolve, reject) => {
      nextTick(() => {
        try {
          resolve(work());
        } catch (err) {
          reject(err);
        }
      });
    });
    if (!cb) return promise;
    promise.then(
      (value) => cb(value),
      (err: unknown) => {
        setLastError(err instanceof Error ? err.message : String(err));
        try {
          cb(undefined);
        } finally {
          setLastError(undefined);
        }
      },
    );
    return undefined;
  };
  /** Like `respond`, for an answer that arrives later: `work` gets `resolve` and `reject`. */
  const respondLater = (args: unknown[], work: (resolve: (value: unknown) => void, reject: (err: Error) => void) => void): unknown => {
    const last = args[args.length - 1];
    const cb = typeof last === "function" ? (last as AnyFn) : undefined;
    const promise = new Promise<unknown>((resolve, reject) => work(resolve, reject));
    if (!cb) return promise;
    promise.then(
      (value) => cb(value),
      (err: unknown) => {
        setLastError(err instanceof Error ? err.message : String(err));
        try {
          cb(undefined);
        } finally {
          setLastError(undefined);
        }
      },
    );
    return undefined;
  };

  // --- storage ------------------------------------------------------------------------------------------------------------
  const memory = new Map<string, string>();
  const backend = (area: Area): StorageLike => (area === "session" ? env.sessionStorage : area === "managed" ? { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v) } : env.localStorage);
  const read = (area: Area): Json | null => {
    try {
      return JSON.parse(backend(area).getItem(PREFIX + area) ?? "null") as Json | null;
    } catch {
      return null;
    }
  };
  const write = (area: Area, items: Json) => backend(area).setItem(PREFIX + area, JSON.stringify(items));
  for (const area of AREAS) {
    if (reset || area === "managed" || read(area) === null) write(area, clone((OPTIONS.seed[area] ?? {}) as Json));
  }
  const bytesOf = (key: string, value: unknown) => key.length + JSON.stringify(value).length;

  const changed = makeEvent();
  const areaEvents = Object.fromEntries(AREAS.map((a) => [a, makeEvent()])) as Record<Area, ReturnType<typeof makeEvent>>;
  const announce = (area: Area, changes: Json) => {
    if (Object.keys(changes).length === 0) return;
    areaEvents[area].fire(changes);
    changed.fire(changes, area);
  };
  // Another page of the preview wrote: the browser tells this page through a storage event (localStorage only).
  env.addEventListener("storage", (e) => {
    if (!e.key || !e.key.startsWith(PREFIX)) return;
    const area = e.key.slice(PREFIX.length) as Area;
    if (!areaEvents[area]) return;
    let before: Json = {};
    let after: Json = {};
    try {
      before = JSON.parse(e.oldValue ?? "{}") as Json;
      after = JSON.parse(e.newValue ?? "{}") as Json;
    } catch {
      /* not ours */
    }
    const changes: Json = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changes[k] = { oldValue: before[k], newValue: after[k] };
    }
    announce(area, changes);
  });

  /** The keys a `get`/`remove`/`getBytesInUse` call names: undefined or null for all, a string, a list, or (get only) an object of defaults. */
  const keysOf = (arg: unknown, allowDefaults: boolean): { all: true } | { keys: string[]; defaults?: Json } => {
    if (arg === undefined || arg === null || typeof arg === "function") return { all: true };
    if (typeof arg === "string") return { keys: [arg] };
    if (Array.isArray(arg)) {
      if (!arg.every((k) => typeof k === "string")) throw new Error("Error in invocation: keys must be strings.");
      return { keys: arg as string[] };
    }
    if (allowDefaults && typeof arg === "object") return { keys: Object.keys(arg as Json), defaults: arg as Json };
    throw new Error("Error in invocation: expected a string, an array of strings, an object or null for the keys.");
  };
  const checkItems = (area: Area, all: Json, incoming: Json) => {
    const limits = LIMITS[area];
    const next = { ...all, ...incoming };
    if (limits.MAX_ITEMS !== undefined && Object.keys(next).length > limits.MAX_ITEMS) throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded: too many items (MAX_ITEMS is " + limits.MAX_ITEMS + ").");
    if (limits.QUOTA_BYTES_PER_ITEM !== undefined) {
      for (const [k, v] of Object.entries(incoming)) {
        if (bytesOf(k, v) > limits.QUOTA_BYTES_PER_ITEM) throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
      }
    }
    const total = Object.entries(next).reduce((sum, [k, v]) => sum + bytesOf(k, v), 0);
    if (total > limits.QUOTA_BYTES) throw new Error("QUOTA_BYTES quota exceeded");
  };
  const makeArea = (area: Area) => {
    const readOnly = area === "managed";
    const refuse = () => {
      throw new Error("This is a read-only store.");
    };
    return {
      ...LIMITS[area],
      get: (...args: unknown[]) =>
        respond(args, () => {
          const all = read(area) ?? {};
          const spec = keysOf(args[0], true);
          if ("all" in spec) return clone(all);
          const out: Json = {};
          for (const k of spec.keys) {
            if (k in all) out[k] = clone(all[k]);
            else if (spec.defaults && spec.defaults[k] !== undefined) out[k] = clone(spec.defaults[k]);
          }
          return out;
        }),
      getKeys: (...args: unknown[]) => respond(args, () => Object.keys(read(area) ?? {})),
      getBytesInUse: (...args: unknown[]) =>
        respond(args, () => {
          const all = read(area) ?? {};
          const spec = keysOf(args[0], false);
          const names = "all" in spec ? Object.keys(all) : spec.keys.filter((k) => k in all);
          return names.reduce((sum, k) => sum + bytesOf(k, all[k]), 0);
        }),
      set: (...args: unknown[]) =>
        respond(args, () => {
          if (readOnly) refuse();
          const items = args[0];
          if (!items || typeof items !== "object" || Array.isArray(items)) throw new Error("Error in invocation: set() takes an object of items.");
          const all = read(area) ?? {};
          const incoming: Json = {};
          for (const [k, v] of Object.entries(items as Json)) {
            if (v === undefined) continue;
            incoming[k] = clone(v);
          }
          checkItems(area, all, incoming);
          const changes: Json = {};
          for (const [k, v] of Object.entries(incoming)) {
            if (JSON.stringify(all[k]) !== JSON.stringify(v)) changes[k] = k in all ? { oldValue: all[k], newValue: v } : { newValue: v };
            all[k] = v;
          }
          write(area, all);
          announce(area, changes);
        }),
      remove: (...args: unknown[]) =>
        respond(args, () => {
          if (readOnly) refuse();
          const spec = keysOf(args[0], false);
          if ("all" in spec) throw new Error("Error in invocation: remove() needs a key or a list of keys.");
          const all = read(area) ?? {};
          const changes: Json = {};
          for (const k of spec.keys) {
            if (k in all) {
              changes[k] = { oldValue: all[k] };
              delete all[k];
            }
          }
          write(area, all);
          announce(area, changes);
        }),
      clear: (...args: unknown[]) =>
        respond(args, () => {
          if (readOnly) refuse();
          const all = read(area) ?? {};
          const changes = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { oldValue: v }]));
          write(area, {});
          announce(area, changes);
        }),
      setAccessLevel: (...args: unknown[]) => respond(args, () => undefined),
      onChanged: areaEvents[area],
    };
  };

  // --- messages between the open pages ---------------------------------------------------------------------------------
  // Like the browser, a message reaches the listeners of the OTHER open pages of the extension, not the sender's own.
  const pageId = Math.random().toString(36).slice(2);
  const channel = env.BroadcastChannel ? new env.BroadcastChannel("extkit-preview") : undefined;
  const listeners: AnyFn[] = [];
  const pending = new Map<string, { resolve: (value: unknown) => void; acked: boolean; settled: boolean }>();
  const mockKey = (message: unknown): string | undefined => {
    if (typeof message === "string") return message;
    if (message && typeof message === "object") {
      for (const field of ["type", "action", "command", "name", "kind", "cmd"]) {
        const v = (message as Json)[field];
        if (typeof v === "string") return v;
      }
    }
    return undefined;
  };
  const senderInfo = () => ({ id: EXTENSION_ID, url: env.location.href, origin: env.location.origin });
  // --- ports (runtime.connect) ---------------------------------------------------------------------------------------------
  interface PortEntry {
    port: Json;
    deliver(data: unknown): void;
    close(error?: string): void;
  }
  const ports = new Map<string, PortEntry>();
  const onConnect = makeEvent();
  /** One end of a port. `send` carries what this end does to the other end. */
  const makePort = (portId: string, name: string, sender: unknown, send: (frame: { kind: "port-msg" | "port-close"; data?: unknown }) => void): Json => {
    const onMessage = makeEvent();
    const onDisconnect = makeEvent();
    let closed = false;
    const port: Json = {
      name,
      sender,
      onMessage,
      onDisconnect,
      postMessage: (data: unknown) => {
        if (closed) throw new Error("Attempting to use a disconnected port object");
        send({ kind: "port-msg", data: clone(data) });
      },
      disconnect: () => {
        if (closed) return;
        closed = true;
        ports.delete(portId);
        send({ kind: "port-close" });
      },
    };
    ports.set(portId, {
      port,
      deliver: (data) => onMessage.fire(clone(data), port),
      close: (error) => {
        if (closed) return;
        closed = true;
        ports.delete(portId);
        if (error) setLastError(error);
        try {
          onDisconnect.fire(port);
        } finally {
          setLastError(undefined);
        }
      },
    });
    return port;
  };
  const connect = (...args: unknown[]) => {
    // connect(extensionId?, { name? })
    const info = args.find((a) => a && typeof a === "object") as { name?: string } | undefined;
    const name = String(info?.name ?? "");
    const portId = Math.random().toString(36).slice(2);
    const noReceiver = "Could not establish connection. Receiving end does not exist.";
    if (selfMessaging || !channel) {
      // One context: the two ends are both here, and the listeners of `onConnect` get the other one.
      const idB = portId + "b";
      const a = makePort(portId, name, undefined, (frame) => nextTick(() => (frame.kind === "port-msg" ? ports.get(idB)?.deliver(frame.data) : ports.get(idB)?.close())));
      if (!onConnect.hasListeners()) {
        nextTick(() => ports.get(portId)?.close(noReceiver));
        return a;
      }
      const b = makePort(idB, name, senderInfo(), (frame) => nextTick(() => (frame.kind === "port-msg" ? ports.get(portId)?.deliver(frame.data) : ports.get(portId)?.close())));
      nextTick(() => onConnect.fire(b));
      return a;
    }
    let acked = false;
    const waiting = { acked: () => (acked = true) };
    connectWaiting.set(portId, waiting);
    const a = makePort(portId, name, undefined, (frame) => channel.postMessage({ kind: frame.kind === "port-msg" ? "port-frame" : "port-close", portId, from: pageId, data: frame.data }));
    channel.postMessage({ kind: "connect", portId, from: pageId, name, sender: senderInfo() });
    env.setTimeout(() => {
      connectWaiting.delete(portId);
      if (!acked) ports.get(portId)?.close(noReceiver);
    }, 60);
    return a;
  };
  const connectWaiting = new Map<string, { acked(): void }>();
  if (channel) {
    channel.onmessage = (event) => {
      const frame = event.data as { kind?: string; portId?: string; from?: string; name?: string; sender?: unknown; data?: unknown } | null;
      if (frame && frame.portId && frame.from !== pageId) {
        if (frame.kind === "connect") {
          if (!onConnect.hasListeners()) return;
          const portId = frame.portId;
          channel.postMessage({ kind: "connect-ack", portId, from: pageId });
          const b = makePort(portId, String(frame.name ?? ""), frame.sender, (out) => channel.postMessage({ kind: out.kind === "port-msg" ? "port-frame" : "port-close", portId, from: pageId, data: out.data }));
          onConnect.fire(b);
        } else if (frame.kind === "connect-ack") connectWaiting.get(frame.portId)?.acked();
        else if (frame.kind === "port-frame") ports.get(frame.portId)?.deliver(frame.data);
        else if (frame.kind === "port-close") ports.get(frame.portId)?.close();
        return;
      }
      const data = event.data as { kind?: string; id?: string; from?: string; to?: string; message?: unknown; sender?: unknown; response?: unknown; empty?: boolean } | null;
      if (!data || !data.id || data.from === pageId) return;
      if (data.kind === "msg") {
        if (listeners.length === 0) return;
        channel.postMessage({ kind: "ack", id: data.id, to: data.from, from: pageId });
        let answered = false;
        const sendResponse = (response?: unknown) => {
          if (answered) return;
          answered = true;
          channel.postMessage({ kind: "res", id: data.id, to: data.from, from: pageId, empty: response === undefined, response: response === undefined ? null : clone(response) });
        };
        for (const fn of [...listeners]) {
          try {
            fn(clone(data.message), data.sender, sendResponse);
          } catch (err) {
            env.console.error(err);
          }
        }
        return;
      }
      if (data.to !== pageId) return;
      const entry = pending.get(data.id);
      if (!entry) return;
      if (data.kind === "ack") entry.acked = true;
      else if (data.kind === "res" && !entry.settled) {
        entry.settled = true;
        pending.delete(data.id);
        entry.resolve(data.empty ? undefined : data.response);
      }
    };
  }
  const sendMessage = (...args: unknown[]) => {
    // sendMessage(message, options?, callback?) or sendMessage(extensionId, message, options?, callback?)
    const withId = typeof args[0] === "string" && args.length >= 2 && args[1] !== undefined && typeof args[1] !== "function";
    const message = withId ? args[1] : args[0];
    if (selfMessaging) {
      // One context: the listeners here answer, at once. The first answer wins; a listener that returns true will answer later.
      return respondLater(args, (resolve) => {
        let responded = false;
        let later = false;
        const sendResponse = (response?: unknown) => {
          if (responded) return;
          responded = true;
          resolve(clone(response));
        };
        for (const fn of [...listeners]) {
          try {
            if (fn(clone(message), { id: EXTENSION_ID }, sendResponse) === true) later = true;
          } catch (err) {
            env.console.error(err);
          }
        }
        if (!responded && !later) resolve(undefined);
      });
    }
    return respondLater(args, (resolve) => {
      const id = Math.random().toString(36).slice(2);
      const entry = { resolve, acked: false, settled: false };
      const canned = () => {
        if (entry.settled) return;
        entry.settled = true;
        const key = mockKey(message);
        const mocks = OPTIONS.messageMocks;
        if (key !== undefined && key in mocks) return resolve(clone(mocks[key]));
        if ("*" in mocks) return resolve(clone(mocks["*"]));
        warn("runtime.sendMessage to a background script (no other open page answered, and --messages has no canned answer)");
        resolve(undefined);
      };
      if (!channel) return canned();
      pending.set(id, entry);
      channel.postMessage({ kind: "msg", id, from: pageId, message: clone(message), sender: senderInfo() });
      // Nobody has said they are listening: use the canned answer. Somebody has, but does not answer: give up after a while.
      env.setTimeout(() => {
        if (entry.settled) return;
        if (!entry.acked) {
          pending.delete(id);
          canned();
          return;
        }
        env.setTimeout(() => {
          if (entry.settled) return;
          entry.settled = true;
          pending.delete(id);
          resolve(undefined);
        }, 1500);
      }, 60);
    });
  };

  // --- i18n --------------------------------------------------------------------------------------------------------------
  let locale = search.get("extkit-locale") || OPTIONS.locale;
  const messageFor = (code: string, name: string) => {
    const table = OPTIONS.locales[code];
    if (!table) return undefined;
    const lower = name.toLowerCase();
    const key = Object.keys(table).find((k) => k.toLowerCase() === lower);
    return key ? table[key] : undefined;
  };
  const rtl = /^(ar|fa|he|iw|ur)(_|-|$)/i;
  const predefined = (name: string): string | undefined => {
    switch (name.toLowerCase()) {
      case "@@extension_id": return EXTENSION_ID;
      case "@@ui_locale": return locale;
      case "@@bidi_dir": return rtl.test(locale) ? "rtl" : "ltr";
      case "@@bidi_reverse_dir": return rtl.test(locale) ? "ltr" : "rtl";
      case "@@bidi_start_edge": return rtl.test(locale) ? "right" : "left";
      case "@@bidi_end_edge": return rtl.test(locale) ? "left" : "right";
      default: return undefined;
    }
  };
  const getMessage = (name: unknown, substitutions?: unknown): string => {
    if (typeof name !== "string") return "";
    const builtIn = predefined(name);
    if (builtIn !== undefined) return builtIn;
    const base = locale.split(/[_-]/)[0] ?? locale;
    const entry = messageFor(locale, name) ?? messageFor(base, name) ?? messageFor(OPTIONS.defaultLocale, name);
    if (!entry || typeof entry.message !== "string") return "";
    const list = substitutions === undefined ? [] : ([] as unknown[]).concat(substitutions).map(String);
    const named = entry.placeholders ?? {};
    const filled = entry.message.replace(/\$([A-Za-z0-9_@]+)\$/g, (whole, p: string) => {
      const found = Object.entries(named).find(([key]) => key.toLowerCase() === p.toLowerCase());
      return found ? String(found[1].content ?? "").replace(/\$([1-9])/g, (_m, n: string) => list[Number(n) - 1] ?? "") : whole;
    });
    return filled.replace(/\$(\$|[1-9])/g, (_m, c: string) => (c === "$" ? "$" : (list[Number(c) - 1] ?? "")));
  };

  // --- permissions -------------------------------------------------------------------------------------------------------
  const manifest = OPTIONS.manifest;
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
  const requiredPermissions = strings(manifest.permissions);
  const requiredOrigins = [...strings(manifest.host_permissions), ...(Array.isArray(manifest.content_scripts) ? (manifest.content_scripts as Json[]).flatMap((c) => strings(c.matches)) : [])];
  const optionalPermissions = strings(manifest.optional_permissions);
  const optionalOrigins = strings(manifest.optional_host_permissions);
  const grantedKey = PREFIX + "permissions";
  const readGranted = (): { permissions: string[]; origins: string[] } => {
    try {
      const v = JSON.parse(env.localStorage.getItem(grantedKey) ?? "null") as { permissions?: string[]; origins?: string[] } | null;
      return { permissions: v?.permissions ?? [], origins: v?.origins ?? [] };
    } catch {
      return { permissions: [], origins: [] };
    }
  };
  if (reset) env.localStorage.setItem(grantedKey, JSON.stringify({ permissions: [], origins: [] }));
  const currentPermissions = () => {
    const granted = readGranted();
    return {
      permissions: [...new Set([...requiredPermissions, ...granted.permissions])],
      origins: [...new Set([...requiredOrigins, ...granted.origins])],
    };
  };
  const originCovered = (have: string[], want: string) => have.includes(want) || have.includes("<all_urls>") || have.includes("*://*/*");
  const permissionEvents = { onAdded: makeEvent(), onRemoved: makeEvent() };

  // --- the pieces of state tests and screenshots may want to read ---------------------------------------------------------
  const actionState: Json = { badgeText: "", badgeBackgroundColor: [0, 0, 0, 0], title: (manifest.action as Json | undefined)?.default_title ?? (manifest.browser_action as Json | undefined)?.default_title ?? manifest.name ?? "", popup: (manifest.action as Json | undefined)?.default_popup ?? (manifest.browser_action as Json | undefined)?.default_popup ?? "", enabled: true, icon: undefined };
  const initialAction = clone(actionState);
  const menus = new Map<string | number, Json>();
  const notifications = new Map<string, Json>();
  const alarms = new Map<string, { info: Json; timer: unknown; repeating: boolean }>();
  const alarmEvents = makeEvent();
  const commandsEvents = makeEvent();

  const platform = env.navigator?.platform ?? "";
  const os = /mac/i.test(platform) ? "mac" : /win/i.test(platform) ? "win" : /android/i.test(platform) ? "android" : /cros/i.test(platform) ? "cros" : "linux";

  const tab = () => ({ id: 1, index: 0, windowId: 1, groupId: -1, active: true, highlighted: true, pinned: false, incognito: false, selected: true, url: env.location.href, title: env.document.title, status: "complete" });
  const windowObject = (populate?: boolean) => ({ id: 1, focused: true, incognito: false, type: "normal", state: "normal", alwaysOnTop: false, ...(populate ? { tabs: [tab()] } : {}) });

  const matchesQuery = (info: Json): boolean => {
    const t = tab() as unknown as Json;
    for (const [k, v] of Object.entries(info)) {
      if (k === "currentWindow" || k === "lastFocusedWindow" || k === "windowId" && v === 1) continue;
      if (k === "url" || k === "title") {
        const patterns = ([] as unknown[]).concat(v).map(String);
        const text = String(t[k]);
        const ok = patterns.some((p) => p === "<all_urls>" || new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(text));
        if (!ok) return false;
      } else if (k in t && t[k] !== v) return false;
    }
    return true;
  };

  // --- more of the API: scripting, declarativeNetRequest, omnibox, cookies, bookmarks, history, downloads, offscreen ------------------
  // Each keeps its state in the page (or in `localStorage` where a real browser would remember it) and is emptied by `reset()`.
  const resets: Array<() => void> = [];
  const persisted = <T>(name: string, empty: () => T) => {
    const key = PREFIX + name;
    const load = (): T => {
      try {
        const text = env.localStorage.getItem(key);
        return text ? (JSON.parse(text) as T) : empty();
      } catch {
        return empty();
      }
    };
    const save = (value: T) => env.localStorage.setItem(key, JSON.stringify(value));
    if (reset) save(empty());
    resets.push(() => save(empty()));
    return { load, save };
  };
  const nextId = (() => {
    let n = 0;
    return () => ++n;
  })();

  // scripting: `func` runs in this page (there is no other tab to inject into), files and other worlds are reported.
  const registeredScripts = new Map<string, Json>();
  const injectedCss: Json[] = [];
  resets.push(() => {
    registeredScripts.clear();
    injectedCss.length = 0;
  });
  const scripting = {
    executeScript: (...args: unknown[]) =>
      respond(args, () => {
        const injection = (args[0] ?? {}) as { func?: unknown; args?: unknown[]; files?: string[]; target?: { tabId?: number } };
        if (!injection.target || typeof injection.target.tabId !== "number") throw new Error("Error in invocation of scripting.executeScript: target.tabId is required.");
        if (typeof injection.func === "function") {
          const call = (injection.func as AnyFn)(...(injection.args ?? []).map((a) => clone(a)));
          return Promise.resolve(call).then((result) => [{ frameId: 0, documentId: "extkit-preview-document", result: clone(result) }]);
        }
        if (injection.files?.length) {
          const files = injection.files;
          const answer = () => files.map(() => ({ frameId: 0, documentId: "extkit-preview-document" }));
          if (!env.loadScript) {
            warn("scripting.executeScript with files (only a func runs, in this page)");
            return answer();
          }
          // There is no other tab to inject into, so the files run in this page, one after the other, as if it were the tab.
          const load = env.loadScript;
          return files
            .reduce<Promise<void>>((done, file) => done.then(() => load(env.location.origin + "/" + file.replace(/^\/+/, ""))), Promise.resolve())
            .then(answer);
        }
        throw new Error("Error in invocation of scripting.executeScript: either func or files must be specified.");
      }),
    insertCSS: (...args: unknown[]) => respond(args, () => void injectedCss.push(clone((args[0] ?? {}) as Json))),
    removeCSS: (...args: unknown[]) =>
      respond(args, () => {
        const css = (args[0] as Json | undefined)?.css;
        const at = injectedCss.findIndex((entry) => entry.css === css);
        if (at >= 0) injectedCss.splice(at, 1);
      }),
    registerContentScripts: (...args: unknown[]) =>
      respond(args, () => {
        const scripts = (args[0] ?? []) as Json[];
        for (const s of scripts) if (registeredScripts.has(String(s.id))) throw new Error(`Duplicate script ID '${String(s.id)}'`);
        for (const s of scripts) registeredScripts.set(String(s.id), { persistAcrossSessions: true, ...clone(s) });
      }),
    getRegisteredContentScripts: (...args: unknown[]) =>
      respond(args, () => {
        const ids = (args[0] as { ids?: string[] } | undefined)?.ids;
        return [...registeredScripts.values()].filter((s) => !ids || ids.includes(String(s.id))).map((s) => clone(s));
      }),
    unregisterContentScripts: (...args: unknown[]) =>
      respond(args, () => {
        const ids = (args[0] as { ids?: string[] } | undefined)?.ids ?? [...registeredScripts.keys()];
        for (const id of ids) if (!registeredScripts.has(id)) throw new Error(`Nonexistent script ID '${id}'`);
        for (const id of ids) registeredScripts.delete(id);
      }),
    updateContentScripts: (...args: unknown[]) =>
      respond(args, () => {
        const scripts = (args[0] ?? []) as Json[];
        for (const s of scripts) if (!registeredScripts.has(String(s.id))) throw new Error(`Nonexistent script ID '${String(s.id)}'`);
        for (const s of scripts) registeredScripts.set(String(s.id), { ...registeredScripts.get(String(s.id)), ...clone(s) });
      }),
    ExecutionWorld: { ISOLATED: "ISOLATED", MAIN: "MAIN" },
    StyleOrigin: { AUTHOR: "AUTHOR", USER: "USER" },
  };

  // declarativeNetRequest: rules are checked and kept (they block nothing, there is no network here).
  const dynamicRules = persisted<Json[]>("dnr-dynamic", () => []);
  let sessionRules: Json[] = [];
  resets.push(() => {
    sessionRules = [];
  });
  const rulesetsEnabled = new Map<string, boolean>(
    ((((manifest.declarative_net_request as Json | undefined)?.rule_resources ?? []) as Json[]).map((r) => [String(r.id), r.enabled !== false]) as Array<[string, boolean]>),
  );
  const initialRulesets = new Map(rulesetsEnabled);
  resets.push(() => {
    rulesetsEnabled.clear();
    for (const [k, v] of initialRulesets) rulesetsEnabled.set(k, v);
  });
  const MAX_DYNAMIC = 30000;
  const MAX_SESSION = 5000;
  const updateRules = (kind: "dynamic" | "session", update: unknown) => {
    const { addRules = [], removeRuleIds = [] } = (update ?? {}) as { addRules?: Json[]; removeRuleIds?: number[] };
    const current: Json[] = kind === "dynamic" ? dynamicRules.load() : sessionRules;
    const kept = current.filter((r) => !removeRuleIds.includes(r.id as number));
    const seen = new Set(kept.map((r) => r.id as number));
    for (const rule of addRules) {
      if (!Number.isInteger(rule.id) || (rule.id as number) < 1) throw new Error(`Rule with id ${String(rule.id)} must have an integer id of at least 1.`);
      if (seen.has(rule.id as number)) throw new Error(`Rule with id ${String(rule.id)} does not have a unique ID.`);
      seen.add(rule.id as number);
      const action = rule.action as Json | undefined;
      if (!action || typeof action.type !== "string") throw new Error(`Rule with id ${String(rule.id)} must have an action with a type.`);
      if (!rule.condition || typeof rule.condition !== "object") throw new Error(`Rule with id ${String(rule.id)} must have a condition.`);
    }
    const next = [...kept, ...addRules.map((r) => ({ priority: 1, ...clone(r) }))];
    if (next.length > (kind === "dynamic" ? MAX_DYNAMIC : MAX_SESSION)) throw new Error(`Rule count exceeded: the limit is ${kind === "dynamic" ? MAX_DYNAMIC : MAX_SESSION}.`);
    if (kind === "dynamic") dynamicRules.save(next);
    else sessionRules = next;
  };
  const pickRules = (rules: Json[], filter: unknown) => {
    const ids = (filter as { ruleIds?: number[] } | undefined)?.ruleIds;
    return rules.filter((r) => !ids || ids.includes(r.id as number)).map((r) => clone(r));
  };
  const declarativeNetRequest = {
    MAX_NUMBER_OF_DYNAMIC_RULES: MAX_DYNAMIC,
    MAX_NUMBER_OF_SESSION_RULES: MAX_SESSION,
    MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 5000,
    MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 50,
    GUARANTEED_MINIMUM_STATIC_RULES: 30000,
    RuleActionType: { BLOCK: "block", REDIRECT: "redirect", ALLOW: "allow", UPGRADE_SCHEME: "upgradeScheme", MODIFY_HEADERS: "modifyHeaders", ALLOW_ALL_REQUESTS: "allowAllRequests" },
    HeaderOperation: { APPEND: "append", SET: "set", REMOVE: "remove" },
    ResourceType: { MAIN_FRAME: "main_frame", SUB_FRAME: "sub_frame", STYLESHEET: "stylesheet", SCRIPT: "script", IMAGE: "image", FONT: "font", OBJECT: "object", XMLHTTPREQUEST: "xmlhttprequest", PING: "ping", CSP_REPORT: "csp_report", MEDIA: "media", WEBSOCKET: "websocket", WEBTRANSPORT: "webtransport", WEBBUNDLE: "webbundle", OTHER: "other" },
    updateDynamicRules: (...args: unknown[]) => respond(args, () => updateRules("dynamic", args[0])),
    updateSessionRules: (...args: unknown[]) => respond(args, () => updateRules("session", args[0])),
    getDynamicRules: (...args: unknown[]) => respond(args, () => pickRules(dynamicRules.load(), typeof args[0] === "function" ? undefined : args[0])),
    getSessionRules: (...args: unknown[]) => respond(args, () => pickRules(sessionRules, typeof args[0] === "function" ? undefined : args[0])),
    getEnabledRulesets: (...args: unknown[]) => respond(args, () => [...rulesetsEnabled].filter(([, on]) => on).map(([id]) => id)),
    updateEnabledRulesets: (...args: unknown[]) =>
      respond(args, () => {
        const { enableRulesetIds = [], disableRulesetIds = [] } = (args[0] ?? {}) as { enableRulesetIds?: string[]; disableRulesetIds?: string[] };
        for (const id of [...enableRulesetIds, ...disableRulesetIds]) if (!rulesetsEnabled.has(id)) throw new Error(`Invalid ruleset id: ${id}`);
        for (const id of disableRulesetIds) rulesetsEnabled.set(id, false);
        for (const id of enableRulesetIds) rulesetsEnabled.set(id, true);
      }),
    getAvailableStaticRuleCount: (...args: unknown[]) => respond(args, () => 30000),
    getDisabledRuleIds: (...args: unknown[]) => respond(args, () => []),
    updateStaticRules: (...args: unknown[]) => respond(args, () => undefined),
    setExtensionActionOptions: (...args: unknown[]) => respond(args, () => undefined),
    getMatchedRules: (...args: unknown[]) => respond(args, () => ({ rulesMatchedInfo: [] })),
    isRegexSupported: (...args: unknown[]) =>
      respond(args, () => {
        try {
          new RegExp(String((args[0] as { regex?: string } | undefined)?.regex ?? ""));
          return { isSupported: true };
        } catch {
          return { isSupported: false, reason: "syntaxError" };
        }
      }),
    onRuleMatchedDebug: makeEvent(),
  };

  // omnibox: the events can be fired with `__extkitPreview.emit("omnibox.onInputChanged", "text", suggest)`.
  let defaultSuggestion: Json | undefined;
  resets.push(() => {
    defaultSuggestion = undefined;
  });
  const omnibox = {
    setDefaultSuggestion: (...args: unknown[]) => respond(args, () => void (defaultSuggestion = clone((args[0] ?? {}) as Json))),
    onInputStarted: makeEvent(),
    onInputChanged: makeEvent(),
    onInputEntered: makeEvent(),
    onInputCancelled: makeEvent(),
    onDeleteSuggestion: makeEvent(),
    OnInputEnteredDisposition: { CURRENT_TAB: "currentTab", NEW_FOREGROUND_TAB: "newForegroundTab", NEW_BACKGROUND_TAB: "newBackgroundTab" },
    DescriptionStyleType: { URL: "url", MATCH: "match", DIM: "dim" },
  };

  // cookies: kept in the page's localStorage, matched by domain, path and scheme like a browser does.
  const cookieStore = persisted<Json[]>("cookies", () => []);
  const cookieEvents = { onChanged: makeEvent() };
  const cookieUrl = (details: unknown) => {
    const url = (details as { url?: string } | undefined)?.url;
    if (!url) throw new Error("Error in invocation of cookies: url is required.");
    return new URL(url);
  };
  /** A domain with or without its leading dot covers the host itself and every subdomain. */
  const domainMatches = (host: string, domain: string) => {
    const bare = domain.replace(/^\./, "");
    return host === bare || host.endsWith("." + bare);
  };
  const cookieMatchesUrl = (c: Json, u: URL) =>
    (c.hostOnly ? u.hostname === c.domain : domainMatches(u.hostname, String(c.domain))) && u.pathname.startsWith(String(c.path)) && (!c.secure || u.protocol === "https:");
  const cookies = {
    get: (...args: unknown[]) =>
      respond(args, () => {
        const d = args[0] as { url: string; name: string };
        const u = cookieUrl(d);
        const found = (cookieStore.load() as Json[]).filter((c) => c.name === d.name && cookieMatchesUrl(c, u)).sort((a, b) => String(b.path).length - String(a.path).length)[0];
        return found ? clone(found) : null;
      }),
    getAll: (...args: unknown[]) =>
      respond(args, () => {
        const d = (args[0] ?? {}) as { url?: string; name?: string; domain?: string; path?: string; secure?: boolean; session?: boolean };
        const u = d.url ? new URL(d.url) : undefined;
        return (cookieStore.load() as Json[])
          .filter((c) => (!u || cookieMatchesUrl(c, u)) && (d.name === undefined || c.name === d.name) && (d.domain === undefined || domainMatches(String(c.domain), d.domain) || String(c.domain).replace(/^\./, "") === d.domain) && (d.path === undefined || c.path === d.path) && (d.secure === undefined || c.secure === d.secure) && (d.session === undefined || c.session === d.session))
          .map((c) => clone(c));
      }),
    set: (...args: unknown[]) =>
      respond(args, () => {
        const d = args[0] as { url: string; name?: string; value?: string; domain?: string; path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: string; expirationDate?: number };
        const u = cookieUrl(d);
        const domain = d.domain ?? u.hostname;
        if (d.domain && !domainMatches(u.hostname, d.domain)) throw new Error("Failed to parse or set cookie named \"" + (d.name ?? "") + "\".");
        const cookie: Json = {
          name: d.name ?? "",
          value: d.value ?? "",
          domain: d.domain ? (d.domain.startsWith(".") ? d.domain : "." + d.domain) : domain,
          hostOnly: !d.domain,
          path: d.path ?? u.pathname.replace(/\/[^/]*$/, "") ?? "/",
          secure: d.secure ?? false,
          httpOnly: d.httpOnly ?? false,
          sameSite: d.sameSite ?? "unspecified",
          session: d.expirationDate === undefined,
          ...(d.expirationDate !== undefined ? { expirationDate: d.expirationDate } : {}),
          storeId: "0",
        };
        if (!cookie.path) cookie.path = "/";
        const all = cookieStore.load() as Json[];
        const same = (c: Json) => c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path;
        const previous = all.find(same);
        const next = [...all.filter((c) => !same(c)), cookie];
        cookieStore.save(next);
        if (previous) cookieEvents.onChanged.fire({ removed: true, cookie: clone(previous), cause: "overwrite" });
        cookieEvents.onChanged.fire({ removed: false, cookie: clone(cookie), cause: "explicit" });
        return clone(cookie);
      }),
    remove: (...args: unknown[]) =>
      respond(args, () => {
        const d = args[0] as { url: string; name: string };
        const u = cookieUrl(d);
        const all = cookieStore.load() as Json[];
        const target = all.find((c) => c.name === d.name && cookieMatchesUrl(c, u));
        if (!target) return null;
        cookieStore.save(all.filter((c) => c !== target && JSON.stringify(c) !== JSON.stringify(target)));
        cookieEvents.onChanged.fire({ removed: true, cookie: clone(target), cause: "explicit" });
        return { url: d.url, name: d.name, storeId: "0" };
      }),
    getAllCookieStores: (...args: unknown[]) => respond(args, () => [{ id: "0", tabIds: [1] }]),
    ...cookieEvents,
  };

  // bookmarks: a tree with the two usual folders, kept in localStorage.
  const bookmarkStore = persisted<{ nodes: Json[]; next: number }>("bookmarks", () => ({
    nodes: [
      { id: "0", title: "", children: ["1", "2"], dateAdded: 0 },
      { id: "1", parentId: "0", index: 0, title: "Bookmarks bar", children: [], dateAdded: 0 },
      { id: "2", parentId: "0", index: 1, title: "Other bookmarks", children: [], dateAdded: 0 },
    ],
    next: 10,
  }));
  const bookmarkEvents = { onCreated: makeEvent(), onRemoved: makeEvent(), onChanged: makeEvent(), onMoved: makeEvent() };
  const bookmarkNode = (all: Json[], node: Json, deep: boolean): Json => {
    const { children, ...rest } = node as Json & { children?: string[] };
    const out: Json = { ...rest };
    if (children) {
      const kids = children.map((id) => all.find((n) => n.id === id)!).filter(Boolean);
      out.children = deep ? kids.map((k) => bookmarkNode(all, k, true)) : kids.map((k) => bookmarkNode(all, k, false));
    }
    return out;
  };
  const withBookmarks = <T>(fn: (state: { nodes: Json[]; next: number }) => T): T => {
    const state = bookmarkStore.load() as { nodes: Json[]; next: number };
    const result = fn(state);
    bookmarkStore.save(state);
    return result;
  };
  const reindex = (state: { nodes: Json[] }, parent: Json) => {
    (parent.children as string[]).forEach((id, index) => {
      const node = state.nodes.find((n) => n.id === id);
      if (node) node.index = index;
    });
  };
  const findNode = (state: { nodes: Json[] }, id: unknown) => {
    const node = state.nodes.find((n) => n.id === String(id));
    if (!node) throw new Error("Can't find bookmark for id.");
    return node;
  };
  const bookmarks = {
    get: (...args: unknown[]) => respond(args, () => withBookmarks((s) => ([] as unknown[]).concat(args[0]).map((id) => bookmarkNode(s.nodes, findNode(s, id), false)))),
    getChildren: (...args: unknown[]) => respond(args, () => withBookmarks((s) => ((findNode(s, args[0]).children ?? []) as string[]).map((id) => bookmarkNode(s.nodes, findNode(s, id), false)))),
    getTree: (...args: unknown[]) => respond(args, () => withBookmarks((s) => [bookmarkNode(s.nodes, findNode(s, "0"), true)])),
    getSubTree: (...args: unknown[]) => respond(args, () => withBookmarks((s) => [bookmarkNode(s.nodes, findNode(s, args[0]), true)])),
    getRecent: (...args: unknown[]) => respond(args, () => withBookmarks((s) => s.nodes.filter((n) => n.url).sort((a, b) => Number(b.dateAdded) - Number(a.dateAdded)).slice(0, Number(args[0]) || 10).map((n) => bookmarkNode(s.nodes, n, false)))),
    search: (...args: unknown[]) =>
      respond(args, () =>
        withBookmarks((s) => {
          const q = args[0];
          const query = typeof q === "string" ? { query: q } : ((q ?? {}) as { query?: string; url?: string; title?: string });
          return s.nodes
            .filter((n) => n.id !== "0")
            .filter((n) => (query.query === undefined || `${String(n.title)} ${String(n.url ?? "")}`.toLowerCase().includes(query.query.toLowerCase())) && (query.url === undefined || n.url === query.url) && (query.title === undefined || n.title === query.title))
            .map((n) => bookmarkNode(s.nodes, n, false));
        }),
      ),
    create: (...args: unknown[]) =>
      respond(args, () =>
        withBookmarks((s) => {
          const d = (args[0] ?? {}) as { parentId?: string; index?: number; title?: string; url?: string };
          const parent = findNode(s, d.parentId ?? "2");
          if (!parent.children) throw new Error("Parent node is not a folder.");
          const node: Json = { id: String(s.next++), parentId: parent.id, title: d.title ?? "", dateAdded: Date.now(), ...(d.url !== undefined ? { url: d.url } : { children: [], dateGroupModified: Date.now() }) };
          const at = Math.min(d.index ?? (parent.children as string[]).length, (parent.children as string[]).length);
          (parent.children as string[]).splice(at, 0, String(node.id));
          s.nodes.push(node);
          reindex(s, parent);
          const made = bookmarkNode(s.nodes, node, false);
          nextTick(() => bookmarkEvents.onCreated.fire(String(node.id), clone(made)));
          return made;
        }),
      ),
    update: (...args: unknown[]) =>
      respond(args, () =>
        withBookmarks((s) => {
          const node = findNode(s, args[0]);
          const changes = (args[1] ?? {}) as { title?: string; url?: string };
          if (changes.title !== undefined) node.title = changes.title;
          if (changes.url !== undefined && node.url !== undefined) node.url = changes.url;
          nextTick(() => bookmarkEvents.onChanged.fire(String(node.id), clone(changes)));
          return bookmarkNode(s.nodes, node, false);
        }),
      ),
    move: (...args: unknown[]) =>
      respond(args, () =>
        withBookmarks((s) => {
          const node = findNode(s, args[0]);
          const d = (args[1] ?? {}) as { parentId?: string; index?: number };
          const from = findNode(s, node.parentId);
          const to = findNode(s, d.parentId ?? node.parentId);
          const oldIndex = (from.children as string[]).indexOf(String(node.id));
          (from.children as string[]).splice(oldIndex, 1);
          const at = Math.min(d.index ?? (to.children as string[]).length, (to.children as string[]).length);
          (to.children as string[]).splice(at, 0, String(node.id));
          node.parentId = to.id;
          reindex(s, from);
          reindex(s, to);
          nextTick(() => bookmarkEvents.onMoved.fire(String(node.id), { parentId: to.id, index: at, oldParentId: from.id, oldIndex }));
          return bookmarkNode(s.nodes, node, false);
        }),
      ),
    remove: (...args: unknown[]) =>
      respond(args, () =>
        withBookmarks((s) => {
          const node = findNode(s, args[0]);
          if (node.parentId === "0" || node.id === "0") throw new Error("Can't modify the root bookmark folders.");
          if ((node.children as string[] | undefined)?.length) throw new Error("Can't remove non-empty folder (use recursive removal instead).");
          const parent = findNode(s, node.parentId);
          const index = (parent.children as string[]).indexOf(String(node.id));
          (parent.children as string[]).splice(index, 1);
          s.nodes = s.nodes.filter((n) => n !== node);
          reindex(s, parent);
          nextTick(() => bookmarkEvents.onRemoved.fire(String(node.id), { parentId: parent.id, index, node: clone(node) }));
        }),
      ),
    removeTree: (...args: unknown[]) =>
      respond(args, () =>
        withBookmarks((s) => {
          const node = findNode(s, args[0]);
          if (node.parentId === "0" || node.id === "0") throw new Error("Can't modify the root bookmark folders.");
          const doomed = new Set<string>();
          const collect = (n: Json) => {
            doomed.add(String(n.id));
            for (const id of (n.children as string[] | undefined) ?? []) collect(findNode(s, id));
          };
          collect(node);
          const parent = findNode(s, node.parentId);
          const index = (parent.children as string[]).indexOf(String(node.id));
          (parent.children as string[]).splice(index, 1);
          s.nodes = s.nodes.filter((n) => !doomed.has(String(n.id)));
          reindex(s, parent);
          nextTick(() => bookmarkEvents.onRemoved.fire(String(node.id), { parentId: parent.id, index, node: clone(node) }));
        }),
      ),
    ...bookmarkEvents,
  };

  // history and downloads
  const historyStore = persisted<Json[]>("history", () => []);
  const historyEvents = { onVisited: makeEvent(), onVisitRemoved: makeEvent() };
  const history = {
    addUrl: (...args: unknown[]) =>
      respond(args, () => {
        const url = String((args[0] as { url?: string } | undefined)?.url ?? "");
        if (!url) throw new Error("Error in invocation of history.addUrl: url is required.");
        const all = historyStore.load() as Json[];
        const found = all.find((h) => h.url === url);
        const item = found ?? { id: String(all.length + 1), url, title: "", visitCount: 0, typedCount: 0, lastVisitTime: 0 };
        item.visitCount = Number(item.visitCount) + 1;
        item.lastVisitTime = Date.now();
        historyStore.save(found ? all : [...all, item]);
        nextTick(() => historyEvents.onVisited.fire(clone(item)));
      }),
    search: (...args: unknown[]) =>
      respond(args, () => {
        const q = (args[0] ?? {}) as { text?: string; startTime?: number; endTime?: number; maxResults?: number };
        return (historyStore.load() as Json[])
          .filter((h) => (!q.text || `${String(h.title)} ${String(h.url)}`.toLowerCase().includes(q.text.toLowerCase())) && (q.startTime === undefined || Number(h.lastVisitTime) >= q.startTime) && (q.endTime === undefined || Number(h.lastVisitTime) <= q.endTime))
          .sort((a, b) => Number(b.lastVisitTime) - Number(a.lastVisitTime))
          .slice(0, q.maxResults ?? 100)
          .map((h) => clone(h));
      }),
    getVisits: (...args: unknown[]) =>
      respond(args, () => {
        const item = (historyStore.load() as Json[]).find((h) => h.url === (args[0] as { url?: string } | undefined)?.url);
        return item ? Array.from({ length: Number(item.visitCount) }, (_, i) => ({ id: String(item.id), visitId: String(i + 1), visitTime: item.lastVisitTime, referringVisitId: "0", transition: "link" })) : [];
      }),
    deleteUrl: (...args: unknown[]) =>
      respond(args, () => {
        const url = (args[0] as { url?: string } | undefined)?.url;
        historyStore.save((historyStore.load() as Json[]).filter((h) => h.url !== url));
        nextTick(() => historyEvents.onVisitRemoved.fire({ allHistory: false, urls: [url] }));
      }),
    deleteRange: (...args: unknown[]) =>
      respond(args, () => {
        const r = (args[0] ?? {}) as { startTime?: number; endTime?: number };
        historyStore.save((historyStore.load() as Json[]).filter((h) => Number(h.lastVisitTime) < Number(r.startTime ?? 0) || Number(h.lastVisitTime) > Number(r.endTime ?? Infinity)));
      }),
    deleteAll: (...args: unknown[]) =>
      respond(args, () => {
        historyStore.save([]);
        nextTick(() => historyEvents.onVisitRemoved.fire({ allHistory: true }));
      }),
    ...historyEvents,
  };

  const downloadItems = new Map<number, Json>();
  const downloadEvents = { onCreated: makeEvent(), onChanged: makeEvent(), onErased: makeEvent(), onDeterminingFilename: makeEvent() };
  resets.push(() => downloadItems.clear());
  const downloads = {
    download: (...args: unknown[]) =>
      respond(args, () => {
        const d = (args[0] ?? {}) as { url?: string; filename?: string };
        if (!d.url) throw new Error("Error in invocation of downloads.download: url is required.");
        const id = nextId();
        const item: Json = { id, url: d.url, finalUrl: d.url, filename: d.filename ?? d.url.split("/").pop() ?? "", state: "complete", paused: false, canResume: false, error: undefined, exists: true, danger: "safe", incognito: false, mime: "application/octet-stream", startTime: new Date().toISOString(), endTime: new Date().toISOString(), bytesReceived: 0, totalBytes: 0, fileSize: 0 };
        downloadItems.set(id, item);
        env.console.info(`[extkit preview] download ${id}: ${d.url}`);
        nextTick(() => downloadEvents.onCreated.fire(clone(item)));
        return id;
      }),
    search: (...args: unknown[]) =>
      respond(args, () => {
        const q = (args[0] ?? {}) as { id?: number; url?: string; state?: string; query?: string[] };
        return [...downloadItems.values()].filter((i) => (q.id === undefined || i.id === q.id) && (q.url === undefined || i.url === q.url) && (q.state === undefined || i.state === q.state) && (!q.query || q.query.every((w) => `${String(i.url)} ${String(i.filename)}`.toLowerCase().includes(w.toLowerCase())))).map((i) => clone(i));
      }),
    erase: (...args: unknown[]) =>
      respond(args, () => {
        const q = (args[0] ?? {}) as { id?: number };
        const erased = [...downloadItems.values()].filter((i) => q.id === undefined || i.id === q.id).map((i) => i.id as number);
        for (const id of erased) downloadItems.delete(id);
        for (const id of erased) nextTick(() => downloadEvents.onErased.fire(id));
        return erased;
      }),
    cancel: (...args: unknown[]) => respond(args, () => undefined),
    pause: (...args: unknown[]) => respond(args, () => undefined),
    resume: (...args: unknown[]) => respond(args, () => undefined),
    open: (...args: unknown[]) => respond(args, () => undefined),
    show: (...args: unknown[]) => respond(args, () => undefined),
    showDefaultFolder: () => undefined,
    setShelfEnabled: () => undefined,
    ...downloadEvents,
  };

  // offscreen documents are not run in a preview, but creating and closing one follows the browser's rules.
  let offscreenDocument: Json | undefined;
  resets.push(() => {
    offscreenDocument = undefined;
  });
  const offscreen = {
    createDocument: (...args: unknown[]) =>
      respond(args, () => {
        if (offscreenDocument) throw new Error("Only a single offscreen document may be created.");
        const d = (args[0] ?? {}) as { url?: string; reasons?: string[]; justification?: string };
        if (!d.url || !d.reasons?.length || !d.justification) throw new Error("Error in invocation of offscreen.createDocument: url, reasons and justification are required.");
        offscreenDocument = clone(d as Json);
        warn("offscreen documents (the page is recorded but not opened)");
      }),
    closeDocument: (...args: unknown[]) =>
      respond(args, () => {
        if (!offscreenDocument) throw new Error("No current offscreen document.");
        offscreenDocument = undefined;
      }),
    hasDocument: (...args: unknown[]) => respond(args, () => Boolean(offscreenDocument)),
    Reason: { TESTING: "TESTING", AUDIO_PLAYBACK: "AUDIO_PLAYBACK", IFRAME_SCRIPTING: "IFRAME_SCRIPTING", DOM_SCRAPING: "DOM_SCRAPING", BLOBS: "BLOBS", DOM_PARSER: "DOM_PARSER", USER_MEDIA: "USER_MEDIA", DISPLAY_MEDIA: "DISPLAY_MEDIA", WEB_RTC: "WEB_RTC", CLIPBOARD: "CLIPBOARD", LOCAL_STORAGE: "LOCAL_STORAGE", WORKERS: "WORKERS", BATTERY_STATUS: "BATTERY_STATUS", MATCH_MEDIA: "MATCH_MEDIA", GEOLOCATION: "GEOLOCATION" },
  };

  const topSites = { get: (...args: unknown[]) => respond(args, () => []) };
  const sessions = { getRecentlyClosed: (...args: unknown[]) => respond(args, () => []), getDevices: (...args: unknown[]) => respond(args, () => []), restore: (...args: unknown[]) => respond(args, () => undefined), MAX_SESSION_RESULTS: 25 };
  const tabGroups = { query: (...args: unknown[]) => respond(args, () => []), TAB_GROUP_ID_NONE: -1, onCreated: makeEvent(), onUpdated: makeEvent(), onRemoved: makeEvent() };
  const browsingData = { remove: (...args: unknown[]) => respond(args, () => undefined), removeCache: (...args: unknown[]) => respond(args, () => undefined), removeCookies: (...args: unknown[]) => respond(args, () => undefined), removeHistory: (...args: unknown[]) => respond(args, () => undefined) };

  const known: Json = {
    runtime: Object.assign(runtime, {
      getURL: (path: unknown) => env.location.origin + "/" + String(path ?? "").replace(/^\/+/, ""),
      getManifest: () => clone(manifest),
      getPlatformInfo: (...args: unknown[]) => respond(args, () => ({ os, arch: "x86-64", nacl_arch: "x86-64" })),
      sendMessage,
      onMessage: {
        addListener: (fn: AnyFn) => void listeners.push(fn),
        removeListener: (fn: AnyFn) => {
          const at = listeners.indexOf(fn);
          if (at >= 0) listeners.splice(at, 1);
        },
        hasListener: (fn: AnyFn) => listeners.includes(fn),
        hasListeners: () => listeners.length > 0,
      },
      onInstalled: makeEvent(),
      onStartup: makeEvent(),
      onSuspend: makeEvent(),
      onUpdateAvailable: makeEvent(),
      onConnect,
      onMessageExternal: makeEvent(),
      connect,
      openOptionsPage: (...args: unknown[]) =>
        respond(args, () => {
          const page = (manifest.options_ui as Json | undefined)?.page ?? manifest.options_page;
          if (typeof page === "string") env.location.assign("/" + page);
          else throw new Error("Could not create an options page.");
        }),
      setUninstallURL: (...args: unknown[]) => respond(args, () => undefined),
      requestUpdateCheck: (...args: unknown[]) => respond(args, () => ({ status: "no_update" })),
      getBackgroundPage: (...args: unknown[]) => respond(args, () => null),
      reload: () => env.location.reload(),
      getContexts: (...args: unknown[]) =>
        respond(args, () => {
          const filter = (typeof args[0] === "object" && args[0] ? args[0] : {}) as { contextTypes?: string[] };
          const all: Json[] = [{ contextType: "TAB", contextId: pageId, tabId: 1, windowId: 1, frameId: 0, documentId: "extkit-preview-document", documentUrl: env.location.href, documentOrigin: env.location.origin, incognito: false }];
          if (offscreenDocument) all.push({ contextType: "OFFSCREEN_DOCUMENT", contextId: "extkit-preview-offscreen", tabId: -1, windowId: -1, frameId: 0, documentUrl: env.location.origin + "/" + String(offscreenDocument.url).replace(/^\/+/, ""), documentOrigin: env.location.origin, incognito: false });
          return all.filter((c) => !filter.contextTypes || filter.contextTypes.includes(String(c.contextType)));
        }),
    }),
    i18n: {
      getMessage,
      getUILanguage: () => locale,
      getAcceptLanguages: (...args: unknown[]) => respond(args, () => [...new Set([locale, OPTIONS.defaultLocale].filter(Boolean))]),
      detectLanguage: (...args: unknown[]) => respond(args, () => ({ isReliable: false, languages: [] })),
    },
    storage: {
      local: makeArea("local"),
      sync: makeArea("sync"),
      session: makeArea("session"),
      managed: makeArea("managed"),
      onChanged: changed,
    },
    tabs: {
      TAB_ID_NONE: -1,
      query: (...args: unknown[]) => respond(args, () => (matchesQuery((typeof args[0] === "object" && args[0] ? args[0] : {}) as Json) ? [tab()] : [])),
      get: (...args: unknown[]) => respond(args, () => tab()),
      getCurrent: (...args: unknown[]) => respond(args, () => tab()),
      create: (...args: unknown[]) =>
        respond(args, () => {
          const url = (args[0] as Json | undefined)?.url;
          if (typeof url === "string") env.open(url, "_blank");
          return tab();
        }),
      update: (...args: unknown[]) =>
        respond(args, () => {
          const info = (typeof args[0] === "object" ? args[0] : args[1]) as Json | undefined;
          if (typeof info?.url === "string") env.location.assign(info.url);
          return tab();
        }),
      remove: (...args: unknown[]) => respond(args, () => env.close()),
      reload: (...args: unknown[]) => respond(args, () => env.location.reload()),
      onUpdated: makeEvent(),
      onActivated: makeEvent(),
      onRemoved: makeEvent(),
      onCreated: makeEvent(),
    },
    windows: {
      WINDOW_ID_NONE: -1,
      WINDOW_ID_CURRENT: -2,
      getCurrent: (...args: unknown[]) => respond(args, () => windowObject(typeof args[0] === "object" && (args[0] as Json | null)?.populate === true)),
      getLastFocused: (...args: unknown[]) => respond(args, () => windowObject(typeof args[0] === "object" && (args[0] as Json | null)?.populate === true)),
      getAll: (...args: unknown[]) => respond(args, () => [windowObject(typeof args[0] === "object" && (args[0] as Json | null)?.populate === true)]),
      get: (...args: unknown[]) => respond(args, () => windowObject()),
      create: (...args: unknown[]) =>
        respond(args, () => {
          const url = (args[0] as Json | undefined)?.url;
          for (const u of ([] as unknown[]).concat(url ?? [])) env.open(String(u), "_blank");
          return windowObject(true);
        }),
      onFocusChanged: makeEvent(),
      onCreated: makeEvent(),
      onRemoved: makeEvent(),
    },
    action: {
      setBadgeText: (...args: unknown[]) => respond(args, () => void (actionState.badgeText = String((args[0] as Json | undefined)?.text ?? ""))),
      getBadgeText: (...args: unknown[]) => respond(args, () => actionState.badgeText),
      setBadgeBackgroundColor: (...args: unknown[]) => respond(args, () => void (actionState.badgeBackgroundColor = (args[0] as Json | undefined)?.color)),
      getBadgeBackgroundColor: (...args: unknown[]) => respond(args, () => actionState.badgeBackgroundColor),
      setBadgeTextColor: (...args: unknown[]) => respond(args, () => undefined),
      setTitle: (...args: unknown[]) => respond(args, () => void (actionState.title = String((args[0] as Json | undefined)?.title ?? ""))),
      getTitle: (...args: unknown[]) => respond(args, () => actionState.title),
      setIcon: (...args: unknown[]) => respond(args, () => void (actionState.icon = clone((args[0] as Json | undefined) ?? {}))),
      setPopup: (...args: unknown[]) => respond(args, () => void (actionState.popup = String((args[0] as Json | undefined)?.popup ?? ""))),
      getPopup: (...args: unknown[]) => respond(args, () => actionState.popup),
      enable: (...args: unknown[]) => respond(args, () => void (actionState.enabled = true)),
      disable: (...args: unknown[]) => respond(args, () => void (actionState.enabled = false)),
      isEnabled: (...args: unknown[]) => respond(args, () => actionState.enabled),
      openPopup: (...args: unknown[]) => respond(args, () => undefined),
      onClicked: makeEvent(),
    },
    alarms: {
      create: (...args: unknown[]) => {
        const name = typeof args[0] === "string" ? args[0] : "";
        const info = ((typeof args[0] === "string" ? args[1] : args[0]) ?? {}) as Json;
        const cb = typeof args[args.length - 1] === "function" ? (args[args.length - 1] as AnyFn) : undefined;
        const existing = alarms.get(name);
        if (existing) (existing.repeating ? env.clearInterval : env.clearTimeout)(existing.timer);
        const delayMs = typeof info.when === "number" ? Math.max(0, info.when - Date.now()) : typeof info.delayInMinutes === "number" ? info.delayInMinutes * 60000 : typeof info.periodInMinutes === "number" ? info.periodInMinutes * 60000 : 0;
        const periodMs = typeof info.periodInMinutes === "number" ? info.periodInMinutes * 60000 : undefined;
        const alarm = { name, scheduledTime: Date.now() + delayMs, ...(periodMs ? { periodInMinutes: info.periodInMinutes } : {}) };
        const fire = () => {
          alarmEvents.fire(clone(alarm));
          if (periodMs) {
            alarm.scheduledTime = Date.now() + periodMs;
          } else alarms.delete(name);
        };
        const entry: { info: Json; timer: unknown; repeating: boolean } = { info: alarm, timer: undefined, repeating: false };
        entry.timer = env.setTimeout(() => {
          fire();
          if (periodMs && alarms.get(name) === entry) {
            entry.repeating = true;
            entry.timer = env.setInterval(fire, periodMs);
          }
        }, delayMs);
        alarms.set(name, entry);
        if (cb) nextTick(() => cb());
        return cb ? undefined : Promise.resolve();
      },
      get: (...args: unknown[]) => respond(args, () => clone(alarms.get(typeof args[0] === "string" ? args[0] : "")?.info)),
      getAll: (...args: unknown[]) => respond(args, () => [...alarms.values()].map((a) => clone(a.info))),
      clear: (...args: unknown[]) =>
        respond(args, () => {
          const name = typeof args[0] === "string" ? args[0] : "";
          const entry = alarms.get(name);
          if (!entry) return false;
          (entry.repeating ? env.clearInterval : env.clearTimeout)(entry.timer);
          alarms.delete(name);
          return true;
        }),
      clearAll: (...args: unknown[]) =>
        respond(args, () => {
          const had = alarms.size > 0;
          for (const entry of alarms.values()) (entry.repeating ? env.clearInterval : env.clearTimeout)(entry.timer);
          alarms.clear();
          return had;
        }),
      onAlarm: alarmEvents,
    },
    permissions: {
      getAll: (...args: unknown[]) => respond(args, () => clone(currentPermissions())),
      contains: (...args: unknown[]) =>
        respond(args, () => {
          const want = (args[0] ?? {}) as { permissions?: string[]; origins?: string[] };
          const have = currentPermissions();
          return (want.permissions ?? []).every((p) => have.permissions.includes(p)) && (want.origins ?? []).every((o) => originCovered(have.origins, o));
        }),
      request: (...args: unknown[]) =>
        respond(args, () => {
          const want = (args[0] ?? {}) as { permissions?: string[]; origins?: string[] };
          const unknownPermissions = (want.permissions ?? []).filter((p) => !optionalPermissions.includes(p) && !requiredPermissions.includes(p));
          const unknownOrigins = (want.origins ?? []).filter((o) => !optionalOrigins.includes(o) && !originCovered(requiredOrigins, o));
          if (unknownPermissions.length || unknownOrigins.length) {
            throw new Error(`All optional permissions must be listed in the manifest's optional_permissions or optional_host_permissions: ${[...unknownPermissions, ...unknownOrigins].join(", ")}`);
          }
          const granted = readGranted();
          const added = { permissions: (want.permissions ?? []).filter((p) => !currentPermissions().permissions.includes(p)), origins: (want.origins ?? []).filter((o) => !originCovered(currentPermissions().origins, o)) };
          env.localStorage.setItem(grantedKey, JSON.stringify({ permissions: [...granted.permissions, ...added.permissions], origins: [...granted.origins, ...added.origins] }));
          if (added.permissions.length || added.origins.length) permissionEvents.onAdded.fire(clone(added));
          return true;
        }),
      remove: (...args: unknown[]) =>
        respond(args, () => {
          const want = (args[0] ?? {}) as { permissions?: string[]; origins?: string[] };
          const required = [...(want.permissions ?? []).filter((p) => requiredPermissions.includes(p)), ...(want.origins ?? []).filter((o) => requiredOrigins.includes(o))];
          if (required.length) throw new Error(`You cannot remove required permissions: ${required.join(", ")}`);
          const granted = readGranted();
          const removed = { permissions: (want.permissions ?? []).filter((p) => granted.permissions.includes(p)), origins: (want.origins ?? []).filter((o) => granted.origins.includes(o)) };
          env.localStorage.setItem(grantedKey, JSON.stringify({ permissions: granted.permissions.filter((p) => !removed.permissions.includes(p)), origins: granted.origins.filter((o) => !removed.origins.includes(o)) }));
          if (removed.permissions.length || removed.origins.length) permissionEvents.onRemoved.fire(clone(removed));
          return true;
        }),
      ...permissionEvents,
    },
    commands: {
      getAll: (...args: unknown[]) =>
        respond(args, () =>
          Object.entries((manifest.commands ?? {}) as Record<string, Json>).map(([name, c]) => ({
            name,
            description: String(c.description ?? ""),
            shortcut: String(((c.suggested_key as Json | undefined)?.default as string | undefined) ?? ""),
          })),
        ),
      onCommand: commandsEvents,
    },
    management: {
      getSelf: (...args: unknown[]) =>
        respond(args, () => ({
          id: EXTENSION_ID,
          name: manifest.name,
          shortName: manifest.short_name ?? manifest.name,
          description: manifest.description ?? "",
          version: manifest.version,
          enabled: true,
          installType: "development",
          type: "extension",
          mayDisable: true,
          permissions: requiredPermissions,
          hostPermissions: requiredOrigins,
        })),
    },
    extension: { getURL: (path: unknown) => env.location.origin + "/" + String(path ?? "").replace(/^\/+/, ""), getBackgroundPage: () => null, inIncognitoContext: false },
    identity: { getRedirectURL: (path?: unknown) => `https://${EXTENSION_ID}.chromiumapp.org/${String(path ?? "").replace(/^\/+/, "")}` },
    contextMenus: {
      create: (...args: unknown[]) => {
        const props = (args[0] ?? {}) as Json;
        const id = (props.id as string | number | undefined) ?? `menu-${menus.size + 1}`;
        menus.set(id, { ...clone(props), id });
        const cb = typeof args[args.length - 1] === "function" ? (args[args.length - 1] as AnyFn) : undefined;
        if (cb) nextTick(() => cb());
        return id;
      },
      update: (...args: unknown[]) => respond(args, () => void menus.set(args[0] as string, { ...(menus.get(args[0] as string) ?? {}), ...clone((args[1] ?? {}) as Json) })),
      remove: (...args: unknown[]) => respond(args, () => void menus.delete(args[0] as string)),
      removeAll: (...args: unknown[]) => respond(args, () => void menus.clear()),
      onClicked: makeEvent(),
    },
    notifications: {
      create: (...args: unknown[]) =>
        respond(args, () => {
          const id = typeof args[0] === "string" && typeof args[1] === "object" ? args[0] : `notification-${notifications.size + 1}`;
          const options = (typeof args[0] === "string" ? args[1] : args[0]) as Json;
          notifications.set(id, clone(options ?? {}));
          env.console.info(`[extkit preview] notification "${id}": ${String(options?.title ?? "")} - ${String(options?.message ?? "")}`);
          return id;
        }),
      clear: (...args: unknown[]) => respond(args, () => notifications.delete(String(args[0]))),
      getAll: (...args: unknown[]) => respond(args, () => Object.fromEntries([...notifications.keys()].map((k) => [k, true]))),
      onClicked: makeEvent(),
      onClosed: makeEvent(),
    },
    sidePanel: {
      setOptions: (...args: unknown[]) => respond(args, () => undefined),
      getOptions: (...args: unknown[]) => respond(args, () => ({ enabled: true })),
      setPanelBehavior: (...args: unknown[]) => respond(args, () => undefined),
      open: (...args: unknown[]) => respond(args, () => undefined),
    },
    idle: { queryState: (...args: unknown[]) => respond(args, () => "active"), setDetectionInterval: () => undefined, onStateChanged: makeEvent() },
  };
  (known.contextMenus as Json).ACTION_MENU_TOP_LEVEL_LIMIT = 6;
  Object.assign(known, { scripting, declarativeNetRequest, omnibox, cookies, bookmarks, history, downloads, offscreen, topSites, sessions, tabGroups, browsingData });
  known.menus = known.contextMenus;
  known.browserAction = known.action;
  known.pageAction = known.action;

  // --- record every call, then wrap the whole thing so a missing API is reported and not a crash -----------------------------
  const record = (api: string, args: unknown[]) => {
    calls.push({ api, args: args.map((a) => (typeof a === "function" ? "[function]" : a)), at: Date.now() });
    if (calls.length > 500) calls.shift();
  };
  const instrument = (target: Json, path: string, seen: Set<unknown>) => {
    if (seen.has(target)) return;
    seen.add(target);
    for (const [key, value] of Object.entries(target)) {
      if (typeof value === "function") {
        const original = value as AnyFn;
        target[key] = (...args: unknown[]) => {
          record(`${path}.${key}`, args);
          return original(...args);
        };
      } else if (value && typeof value === "object" && !Array.isArray(value)) instrument(value as Json, `${path}.${key}`, seen);
    }
  };
  for (const [name, value] of Object.entries(known)) if (value && typeof value === "object") instrument(value as Json, name, new Set());

  const unknownMember = (path: string): unknown =>
    new Proxy(function () {}, {
      get: (_t, key) => (key === "then" ? undefined : ["addListener", "removeListener", "hasListener", "hasListeners"].includes(String(key)) ? () => (String(key).startsWith("has") ? false : undefined) : unknownMember(path + "." + String(key))),
      apply: (_t, _this, args: unknown[]) => {
        warn(path);
        record(path + " (not simulated)", args);
        return respond(args, () => undefined);
      },
    });
  const api = new Proxy(known, {
    get: (target, key) => (key in target ? target[key as string] : typeof key === "symbol" ? undefined : new Proxy({}, { get: (_t, member) => (typeof member === "symbol" ? undefined : unknownMember(String(key) + "." + String(member))) })),
    has: () => true,
  });

  // --- the background page (--background) ---------------------------------------------------------------------------------------
  // The first open page keeps a hidden page that runs the built background script; when that page closes, the next one does. In
  // the background page itself, the events a browser fires when it starts the extension are fired once its scripts have loaded.
  const installedKey = PREFIX + "installed";
  const isBackgroundPage = Boolean(OPTIONS.background) && env.location.pathname === OPTIONS.background?.pagePath;
  let hosted: { window(): unknown } | undefined;
  if (OPTIONS.background && !isBackgroundPage) {
    hosted = env.hostBackground?.(OPTIONS.background.pagePath + env.location.search);
    if (!hosted) warn("running the background script (this browser or address cannot share it between pages: open " + OPTIONS.background.pagePath + " in a tab of its own)");
  }
  if (isBackgroundPage) {
    if (reset) env.localStorage.setItem(installedKey, "");
    env.addEventListener("load", () => {
      env.setTimeout(() => {
        const first = !env.localStorage.getItem(installedKey);
        env.localStorage.setItem(installedKey, "1");
        if (first) (known.runtime as Json & { onInstalled: ReturnType<typeof makeEvent> }).onInstalled.fire({ reason: "install" });
        else (known.runtime as Json & { onStartup: ReturnType<typeof makeEvent> }).onStartup.fire();
      }, 0);
    });
  }
  // A page that closes ends its ports, as in the browser.
  env.addEventListener("pagehide", () => {
    for (const entry of [...ports.values()]) (entry.port.disconnect as () => void)();
  });

  // --- controls for the person (or the test) looking at the page ---------------------------------------------------------------
  const controls = {
    /** Every API call the page made, newest last (up to 500). */
    calls,
    /** What the page left behind. */
    state: {
      action: actionState,
      menus: () => [...menus.values()],
      notifications: () => Object.fromEntries(notifications),
      alarms: () => [...alarms.values()].map((a) => clone(a.info)),
      permissions: () => currentPermissions(),
      scripting: () => ({ registered: [...registeredScripts.values()].map((s) => clone(s)), css: clone(injectedCss) }),
      declarativeNetRequest: () => ({ dynamic: clone(dynamicRules.load() as Json[]), session: clone(sessionRules), enabledRulesets: [...rulesetsEnabled].filter(([, on]) => on).map(([id]) => id) }),
      omnibox: () => ({ defaultSuggestion: clone(defaultSuggestion) }),
      cookies: () => clone(cookieStore.load() as Json[]),
      bookmarks: () => clone((bookmarkStore.load() as { nodes: Json[] }).nodes),
      history: () => clone(historyStore.load() as Json[]),
      downloads: () => [...downloadItems.values()].map((i) => clone(i)),
      offscreen: () => clone(offscreenDocument),
    },
    storage: { dump: (area: Area = "local") => clone(read(area) ?? {}) },
    /** Shows another language (the pages already open do not change until reloaded). */
    setLocale: (code: string) => {
      locale = code;
    },
    get locale() {
      return locale;
    },
    options: OPTIONS,
    /** Fires an event of the API by its path, for example `emit("action.onClicked", { id: 1 })` or `emit("runtime.onStartup")`. */
    emit: (path: string, ...args: unknown[]) => {
      const event = path.split(".").reduce<unknown>((o, k) => (o as Json | undefined)?.[k], known) as { fire?: (...a: unknown[]) => void } | undefined;
      if (!event?.fire) throw new Error(`${path} is not an event of the simulated API.`);
      event.fire(...args);
    },
    /** With `--background`: the controls of the background page this page keeps running (`undefined` in the other pages). */
    get background(): unknown {
      return (hosted?.window() as { __extkitPreview?: unknown } | undefined)?.__extkitPreview;
    },
    /** Removes every listener (what a restarted service worker loses), and keeps the data. */
    clearListeners: () => {
      listeners.length = 0;
      for (const fns of eventSets) fns.clear();
    },
    /** Back to how the page started: the seed, no listeners, no alarms, menus, notifications, grants or call log. The objects stay the same ones. */
    reset: () => {
      controls.clearListeners();
      for (const area of AREAS) write(area, clone((OPTIONS.seed[area] ?? {}) as Json));
      for (const entry of alarms.values()) (entry.repeating ? env.clearInterval : env.clearTimeout)(entry.timer);
      alarms.clear();
      menus.clear();
      notifications.clear();
      for (const key of Object.keys(actionState)) delete actionState[key];
      Object.assign(actionState, clone(initialAction));
      for (const again of resets) again();
      env.localStorage.setItem(grantedKey, JSON.stringify({ permissions: [], origins: [] }));
      calls.length = 0;
      warned.clear();
      pending.clear();
      for (const entry of [...ports.values()]) entry.close();
      connectWaiting.clear();
      setLastError(undefined);
      locale = OPTIONS.locale;
    },
  };
  env.define("chrome", api);
  env.define("browser", api);
  env.define("__extkitPreview", controls);
  return { api, controls };
}

