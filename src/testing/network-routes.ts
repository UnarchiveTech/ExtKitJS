// `ext.route(pattern, handler)`: answer a request a page (or, in Chrome, a service worker) makes with something the test chose. This file
// holds what is the same in every browser: how a pattern matches a request, which route answers, and how an answer is built. The
// browsers differ in how a request is stopped and answered; that is in `chrome-network.ts` and `firefox-network.ts`.

export interface RouteRequest {
  url: string;
  method: string;
  /**
   * Header names are lower case. These are the headers the request had when the browser stopped it, before it adds the ones only the network stack knows: the cookie,
   * the referrer and the origin are not reliably in this list, though a request that goes on to the network carries them. Do not assert that `cookie` is absent: Chrome
   * lists it in some versions, and Firefox lists it only for the background's `fetch` with `credentials: "include"` when the extension may read cookies. To check a leak, use
   * `credentials` and `referrerPolicy` below. Chrome lists what the browser
   * set by itself (`accept`, `user-agent`); in Firefox a request of the background lists those two and what the script set.
   */
  headers: Record<string, string>;
  /**
   * The `credentials` option of the `fetch` (`"omit"`, `"same-origin"`, `"include"`): whether the browser would send cookies. Known for `fetch` calls of the extension's background in
   * Firefox; `undefined` elsewhere.
   */
  credentials?: "omit" | "same-origin" | "include" | undefined;
  /** The `referrer` option of the `fetch` (`"about:client"` for the default). Firefox background `fetch` only. */
  referrer?: string | undefined;
  /** The referrer policy of the request (`"unsafe-url"`, `"no-referrer"`, `""` for the default). Chrome (any request) and Firefox background `fetch`. */
  referrerPolicy?: string | undefined;
  /** The body of a POST and the like, when it is text. Chrome only: Firefox does not give a test the body of a request. */
  postData?: string | undefined;
}

export interface RouteResponse {
  /** Default: 200. */
  status?: number;
  headers?: Record<string, string>;
  /** Text, or bytes. */
  body?: string | Uint8Array;
  /** A value sent as JSON (sets `content-type: application/json` unless a header says otherwise). Used when there is no `body`. */
  json?: unknown;
  /** Default: `application/json` for `json`, otherwise `text/plain; charset=utf-8`. */
  contentType?: string;
}

/**
 * What a route answers with:
 * - a `RouteResponse`: the request is answered with it and never reaches the network;
 * - `"continue"`: the request goes to the network as it is;
 * - `"abort"` or `{ abort: "reason" }`: the request fails, as if the network were down;
 * - nothing (`undefined`): this route passes, and the next route that matches is asked (and, after the last one, the network).
 */
export type RouteResult = RouteResponse | "continue" | "abort" | { abort: string } | undefined | void;
export type RouteHandler = RouteResult | ((request: RouteRequest) => RouteResult | Promise<RouteResult>);

/**
 * A URL pattern. A string is a glob where `*` matches any text (also `/`): `https://api.example.com/*`, `*://*.example.com/v1/*`. A
 * RegExp is tested against the whole URL. An object adds a method: `{ url: "https://api.example.com/*", method: "POST" }`.
 */
export type RoutePattern = string | RegExp | { url: string | RegExp; method?: string };

export interface RouteHandle {
  /** Stops this route from answering. */
  unroute(): void;
  /** The requests this route answered, passed on or let through, in order. */
  readonly requests: readonly RouteRequest[];
}

/** What the browser has to do with a request. */
export type RouteDecision =
  | { kind: "fulfill"; status: number; headers: Record<string, string>; body: Uint8Array }
  | { kind: "abort"; reason: string }
  | { kind: "continue" };

const GLOB_SPECIALS = /[.+?^${}()|[\]\\]/g;

/** The RegExp for a glob: `*` is any text, the rest is literal. */
export function globToRegExp(glob: string): RegExp {
  return new RegExp("^" + glob.replace(GLOB_SPECIALS, "\\$&").replace(/\*/g, ".*") + "$", "s");
}

export function matcher(pattern: RoutePattern): (request: RouteRequest) => boolean {
  const spec = typeof pattern === "string" || pattern instanceof RegExp ? { url: pattern } : pattern;
  const urlTest = typeof spec.url === "string" ? globToRegExp(spec.url) : spec.url;
  const method = "method" in spec && spec.method ? spec.method.toUpperCase() : undefined;
  return (request) => {
    if (method && request.method.toUpperCase() !== method) return false;
    urlTest.lastIndex = 0;
    return urlTest.test(request.url);
  };
}

const textEncoder = new TextEncoder();

/** The bytes and headers of an answer. Header names are lower case; a header the test set wins over the defaults. */
export function buildResponse(response: RouteResponse): Extract<RouteDecision, { kind: "fulfill" }> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers ?? {})) headers[name.toLowerCase()] = value;
  let body: Uint8Array;
  let type = response.contentType;
  if (response.body !== undefined) {
    body = typeof response.body === "string" ? textEncoder.encode(response.body) : response.body;
    type ??= "text/plain; charset=utf-8";
  } else if (response.json !== undefined) {
    body = textEncoder.encode(JSON.stringify(response.json));
    type ??= "application/json";
  } else {
    body = new Uint8Array();
  }
  if (!headers["content-type"] && body.length > 0) headers["content-type"] = type ?? "text/plain; charset=utf-8";
  // An extension page, a worker or another site asking for a mocked address would be refused for lack of this, as it would be by a
  // real server that does not send it; a mock that has a test fail for that is more in the way than it is faithful.
  if (!headers["access-control-allow-origin"]) headers["access-control-allow-origin"] = "*";
  return { kind: "fulfill", status: response.status ?? 200, headers, body };
}

interface Route {
  matches: (request: RouteRequest) => boolean;
  handler: RouteHandler;
  requests: RouteRequest[];
}

/** The routes a test has set, and the rule for which one answers: the last one set that matches, falling back to the one before it. */
export class RouteTable {
  private routes: Route[] = [];
  private listeners = new Set<(active: boolean) => void>();

  /** Called with true when the first route is set and with false when the last one is gone. */
  onActiveChange(fn: (active: boolean) => void): void {
    this.listeners.add(fn);
  }

  get size(): number {
    return this.routes.length;
  }

  add(pattern: RoutePattern, handler: RouteHandler): RouteHandle {
    const route: Route = { matches: matcher(pattern), handler, requests: [] };
    const wasEmpty = this.routes.length === 0;
    this.routes.push(route);
    if (wasEmpty) for (const fn of this.listeners) fn(true);
    return {
      unroute: () => {
        const at = this.routes.indexOf(route);
        if (at < 0) return;
        this.routes.splice(at, 1);
        if (this.routes.length === 0) for (const fn of this.listeners) fn(false);
      },
      requests: route.requests,
    };
  }

  clear(): void {
    if (this.routes.length === 0) return;
    this.routes = [];
    for (const fn of this.listeners) fn(false);
  }

  /** Asks the routes, newest first, until one answers. No route that matches means the network. */
  async decide(request: RouteRequest): Promise<RouteDecision> {
    for (const route of [...this.routes].reverse()) {
      if (!route.matches(request)) continue;
      route.requests.push(request);
      let result: RouteResult;
      try {
        result = typeof route.handler === "function" ? await route.handler(request) : route.handler;
      } catch (err) {
        // A handler that throws fails the request, and says why where the test can see it.
        console.error(`[extkit test] a route for ${request.url} threw:`, err);
        return { kind: "abort", reason: "failed" };
      }
      if (result === undefined) continue;
      if (result === "continue") return { kind: "continue" };
      if (result === "abort") return { kind: "abort", reason: "failed" };
      if (typeof result === "object" && "abort" in result) return { kind: "abort", reason: result.abort || "failed" };
      return buildResponse(result as RouteResponse);
    }
    return { kind: "continue" };
  }
}
