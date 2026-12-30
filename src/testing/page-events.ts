// `page.on("console" | "pageerror", listener)`: what the page logs and what it throws, delivered to the test as it happens. The page itself collects them
// (the same way in Chrome and Firefox, and on extension pages, where Firefox reports nothing over its protocol), and the test reads them every 100 ms.

type Evaluate = <T>(fn: string | ((...args: never[]) => T), ...args: unknown[]) => Promise<T>;

export interface PageConsoleMessage {
  /** `log`, `info`, `warn`, `error` or `debug`. */
  type: string;
  /** The arguments, as text, joined by spaces. */
  text: string;
}

export interface PageErrorInfo {
  message: string;
  stack?: string | undefined;
}

export interface TestPageEvents {
  /**
   * Listens to what the page logs (`"console"`) or throws and does not catch (`"pageerror"`: an uncaught error or an unhandled promise rejection). Gives a function
   * that stops listening. Only what happens after the first listener is added is seen, and the page is asked every 100 ms.
   */
  on(event: "console", listener: (message: PageConsoleMessage) => void): () => void;
  on(event: "pageerror", listener: (error: PageErrorInfo) => void): () => void;
  /** Stops the polling (the page is closing). */
  stopEvents(): void;
}

/** An expression that installs the collector if the page has none (a reloaded page has not) and answers with what was collected, as JSON text. */
export const PAGE_EVENTS_SOURCE = `(() => {
  const fmt = (v) => { if (typeof v === "string") return v; if (v instanceof Error) return v.message; try { const t = JSON.stringify(v); return t === undefined ? String(v) : t; } catch (e) { return String(v); } };
  if (!window.__extkitEvents) {
    const queue = [];
    Object.defineProperty(window, "__extkitEvents", { value: queue, configurable: true });
    for (const type of ["log", "info", "warn", "error", "debug"]) {
      const original = console[type].bind(console);
      console[type] = (...args) => { queue.push({ kind: "console", type, text: args.map(fmt).join(" ") }); original(...args); };
    }
    window.addEventListener("error", (e) => queue.push({ kind: "pageerror", message: String((e.error && e.error.message) || e.message || "error"), stack: e.error && e.error.stack ? String(e.error.stack) : undefined }));
    window.addEventListener("unhandledrejection", (e) => queue.push({ kind: "pageerror", message: String((e.reason && e.reason.message) || e.reason), stack: e.reason && e.reason.stack ? String(e.reason.stack) : undefined }));
  }
  return JSON.stringify(window.__extkitEvents.splice(0));
})()`;

export function createPageEvents(evaluate: Evaluate, pollMs = 100): TestPageEvents {
  const listeners = { console: new Set<(m: PageConsoleMessage) => void>(), pageerror: new Set<(e: PageErrorInfo) => void>() };
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let failures = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const events = JSON.parse(await evaluate<string>(PAGE_EVENTS_SOURCE)) as Array<{ kind: string; type?: string; text?: string; message?: string; stack?: string }>;
      failures = 0;
      for (const event of events) {
        if (event.kind === "console") for (const l of [...listeners.console]) l({ type: event.type ?? "log", text: event.text ?? "" });
        else for (const l of [...listeners.pageerror]) l({ message: event.message ?? "", stack: event.stack });
      }
    } catch {
      // The page is between documents or closed: try again, and give up after a while.
      if (++failures > 50) stop();
    } finally {
      busy = false;
    }
  };
  const start = () => {
    if (timer) return;
    failures = 0;
    timer = setInterval(() => void tick(), pollMs);
    (timer as { unref?: () => void }).unref?.();
    void tick(); // installs the collector at once
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  return {
    on: ((event: "console" | "pageerror", listener: never) => {
      (listeners[event] as Set<unknown>).add(listener);
      start();
      return () => {
        (listeners[event] as Set<unknown>).delete(listener);
        if (listeners.console.size + listeners.pageerror.size === 0) stop();
      };
    }) as TestPageEvents["on"],
    stopEvents: stop,
  };
}
