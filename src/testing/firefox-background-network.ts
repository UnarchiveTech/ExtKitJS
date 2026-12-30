// Answering requests of an extension's background page in Firefox. WebDriver BiDi does not see them (the background is not a page of the
// browser session), so the background's `fetch` is replaced instead: the replacement asks the test's extension page
// (`extkit-test-bridge.html`) what to do with each http or https request, and the test answers it from its routes.
//
// What this reaches and what it does not: `fetch` calls made by the background's own code. Not `XMLHttpRequest`, `WebSocket`, `EventSource`,
// scripts or images the background loads, and nothing the browser itself requests. The background has to be running: Firefox unloads an idle
// event page, and a page that starts again has its own `fetch` back (the test notices on its next look and replaces it again).
import type { RouteDecision, RouteRequest, RouteTable } from "./network-routes";
import { inBackground } from "./firefox-background";

/** Where the test's extension page keeps what the background asked: requests not yet looked at, and the way to answer one. Compiled by BiDi. */
export const BRIDGE_ROUTE_SETUP = `(() => {
  if (window.__extkitRoute) return true;
  const api = globalThis.browser ?? globalThis.chrome;
  const pending = new Map();
  let next = 0;
  const queue = [];
  window.__extkitRoute = {
    take: () => queue.splice(0),
    answer: (id, decision) => { const resolve = pending.get(id); if (resolve) { pending.delete(id); resolve(decision); } },
    releaseAll: () => { for (const resolve of pending.values()) resolve({ kind: "continue" }); pending.clear(); },
  };
  api.runtime.onMessage.addListener((message) => {
    if (!message || !message.__extkitRoute) return undefined;
    return new Promise((resolve) => { const id = ++next; pending.set(id, resolve); queue.push({ id, request: message.__extkitRoute }); });
  });
  return true;
})()`;

/** Replaces the background's `fetch`. Runs with the background's variables in scope (see `inBackground`). */
export const BACKGROUND_FETCH_OVERRIDE = `(() => {
  if (globalThis.__extkitOriginalFetch) return true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.__extkitOriginalFetch = original;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (!/^https?:/i.test(request.url)) return original(request);
    const headers = {};
    request.headers.forEach((value, name) => { headers[name] = value; });
    // What the browser adds to a script's fetch that the Request does not list, as Chrome lists it (the cookie, the referrer and the origin are not known here).
    if (!("accept" in headers)) headers.accept = "*/*";
    if (!("user-agent" in headers)) headers["user-agent"] = globalThis.navigator ? globalThis.navigator.userAgent : "";
    let postData;
    if (request.method !== "GET" && request.method !== "HEAD") {
      try { postData = await request.clone().text(); } catch (e) { postData = undefined; }
    }
    const api = globalThis.browser ?? globalThis.chrome;
    // The cookies the browser would send: a request with credentials "include" carries the cookies for its address. Listed when the extension may read cookies.
    if (request.credentials === "include" && !("cookie" in headers) && api.cookies && api.cookies.getAll) {
      try {
        const list = await api.cookies.getAll({ url: request.url });
        if (list.length > 0) headers.cookie = list.map((c) => c.name + "=" + c.value).join("; ");
      } catch (e) { /* no permission for that address: nothing is listed */ }
    }
    let decision;
    try {
      decision = await api.runtime.sendMessage({ __extkitRoute: { url: request.url, method: request.method, headers, postData, credentials: request.credentials, referrer: request.referrer, referrerPolicy: request.referrerPolicy } });
    } catch (e) {
      decision = undefined; // nobody to ask: the request goes out
    }
    if (!decision || decision.kind === "continue") return original(request);
    if (decision.kind === "abort") throw new TypeError("NetworkError when attempting to fetch resource.");
    const bytes = Uint8Array.from(atob(decision.body), (c) => c.charCodeAt(0));
    const response = new Response([204, 205, 304].includes(decision.status) ? null : bytes, { status: decision.status, headers: decision.headers });
    // A Response made by a script has an empty url; a real one has the address it was fetched from, and so does the answer in Chrome.
    Object.defineProperty(response, "url", { value: request.url, configurable: true });
    return response;
  };
  return true;
})()`;

export const BACKGROUND_FETCH_RESTORE = `(() => {
  if (globalThis.__extkitOriginalFetch) { globalThis.fetch = globalThis.__extkitOriginalFetch; delete globalThis.__extkitOriginalFetch; }
  return true;
})()`;

export const BACKGROUND_FETCH_CHECK = `typeof globalThis.__extkitOriginalFetch`;

interface Asked {
  id: number;
  request: RouteRequest;
}

type Evaluate = (expression: string) => Promise<unknown>;

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** What the background is told: the answer, with the body as base64 text. */
export function backgroundDecision(decision: RouteDecision): { kind: string; status?: number; headers?: Record<string, string>; body?: string } {
  if (decision.kind === "fulfill") return { kind: "fulfill", status: decision.status, headers: decision.headers, body: toBase64(decision.body) };
  return { kind: decision.kind };
}

export class FirefoxBackgroundMocker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private looking = false;
  private lastCheck = 0;
  private active = false;

  constructor(
    /** Runs an expression in the test's extension page. */
    private readonly inBridge: Evaluate,
    private readonly routes: RouteTable,
    private readonly pollMs = 40,
  ) {}

  /** True when the background was reached. False when the extension has no background page (nothing to replace). */
  async enable(): Promise<boolean> {
    if (this.active) return true;
    await this.inBridge(BRIDGE_ROUTE_SETUP);
    try {
      await this.inBridge(inBackground(BACKGROUND_FETCH_OVERRIDE));
    } catch (err) {
      if (String(err instanceof Error ? err.message : err).includes("no background page")) return false;
      throw err;
    }
    this.active = true;
    this.timer = setInterval(() => void this.look(), this.pollMs);
    return true;
  }

  private async look(): Promise<void> {
    if (this.looking || !this.active) return;
    this.looking = true;
    try {
      const asked = (await this.inBridge("window.__extkitRoute.take()")) as Asked[];
      for (const { id, request } of asked ?? []) {
        let decision: RouteDecision;
        try {
          decision = await this.routes.decide(request);
        } catch {
          decision = { kind: "continue" };
        }
        await this.inBridge(`window.__extkitRoute.answer(${id}, ${JSON.stringify(backgroundDecision(decision))})`);
      }
      // An event page that was unloaded and started again has its own fetch back: it is replaced again, about once a second.
      if (Date.now() - this.lastCheck > 1000) {
        this.lastCheck = Date.now();
        if ((await this.inBridge(inBackground(BACKGROUND_FETCH_CHECK))) !== "function") await this.inBridge(inBackground(BACKGROUND_FETCH_OVERRIDE));
      }
    } catch {
      /* the browser is closing, or the page was replaced: the next look tries again */
    } finally {
      this.looking = false;
    }
  }

  async disable(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inBridge("window.__extkitRoute.releaseAll()").catch(() => undefined);
    await this.inBridge(inBackground(BACKGROUND_FETCH_RESTORE)).catch(() => undefined);
  }
}
