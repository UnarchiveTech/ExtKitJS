// Answering requests in Firefox: WebDriver BiDi's `network.addIntercept` stops a request on a web page or an extension page and the test decides
// (`network.provideResponse`, `network.failRequest`, `network.continueRequest`). It does not reach the extension's background page, which is not a
// page of the browser session: a request the background makes is not seen.
import type { WebDriverBiDiClient } from "../browsers/bidi";
import type { RouteDecision, RouteRequest, RouteTable } from "./network-routes";

interface BidiHeader {
  name: string;
  value: { type: string; value: string };
}

interface BeforeRequestSent {
  isBlocked?: boolean;
  request: { request: string; url: string; method: string; headers?: BidiHeader[]; body?: { value?: string } };
}

export class FirefoxNetworkMocker {
  private interceptId: string | undefined;
  private stop: (() => void) | undefined;
  private active = false;

  constructor(
    private readonly bidi: WebDriverBiDiClient,
    private readonly routes: RouteTable,
  ) {}

  async enable(): Promise<void> {
    if (this.active) return;
    this.active = true;
    this.stop = this.bidi.onEvent("network.beforeRequestSent", (params) => void this.paused(params as BeforeRequestSent));
    await this.bidi.send("session.subscribe", { events: ["network.beforeRequestSent"] });
    // Only http and https: the extension's own files are not what a test mocks.
    const added = await this.bidi.send<{ intercept: string }>("network.addIntercept", {
      phases: ["beforeRequestSent"],
      urlPatterns: [
        { type: "pattern", protocol: "http" },
        { type: "pattern", protocol: "https" },
      ],
    });
    this.interceptId = added.intercept;
  }

  private async paused(event: BeforeRequestSent): Promise<void> {
    if (!event.isBlocked) return;
    const headers: Record<string, string> = {};
    for (const h of event.request.headers ?? []) headers[h.name.toLowerCase()] = h.value?.value ?? "";
    const request: RouteRequest = { url: event.request.url, method: event.request.method, headers, postData: undefined };
    const id = event.request.request;
    let decision: RouteDecision;
    try {
      decision = await this.routes.decide(request);
    } catch {
      decision = { kind: "continue" };
    }
    try {
      if (decision.kind === "fulfill") {
        await this.bidi.send("network.provideResponse", {
          request: id,
          statusCode: decision.status,
          reasonPhrase: "OK",
          headers: Object.entries(decision.headers).map(([name, value]) => ({ name, value: { type: "string", value } })),
          body: { type: "base64", value: Buffer.from(decision.body).toString("base64") },
        });
      } else if (decision.kind === "abort") {
        await this.bidi.send("network.failRequest", { request: id });
      } else {
        await this.bidi.send("network.continueRequest", { request: id });
      }
    } catch {
      /* the page navigated away or closed while the answer was being decided */
    }
  }

  /** Stops intercepting. A request that is waiting is let through. */
  async disable(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    this.stop?.();
    this.stop = undefined;
    if (this.interceptId) await this.bidi.send("network.removeIntercept", { intercept: this.interceptId }).catch(() => {});
    this.interceptId = undefined;
  }
}
