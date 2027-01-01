// Answering requests in Chrome: the DevTools `Fetch` domain stops a request on a tab or a service worker and lets the test decide. The
// browser-wide connection hears about every tab and worker as it appears, attaches to it and turns `Fetch` on, so pages that open later
// and a service worker that restarts are covered too.
import { WebDriverBiDiClient } from "../browsers/bidi";
import type { RouteDecision, RouteRequest, RouteTable } from "./network-routes";

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

/** What is worth intercepting: the pages and workers of the extension and of the sites it works on. Chrome's own pages and DevTools are left alone. */
function interesting(info: TargetInfo): boolean {
  if (info.type !== "page" && info.type !== "service_worker" && info.type !== "background_page") return false;
  return !/^(chrome|devtools|chrome-untrusted|chrome-search):/.test(info.url);
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

export class ChromeNetworkMocker {
  private client: WebDriverBiDiClient | undefined;
  /** flat session id for a target that is intercepted */
  private sessions = new Map<string, string>();
  private stops: Array<() => void> = [];
  /** an attach that is under way, so a caller can wait for the one a browser event started */
  private attaching = new Map<string, Promise<void>>();
  private active = false;

  constructor(
    private readonly browserWsUrl: string,
    private readonly routes: RouteTable,
  ) {}

  async enable(): Promise<void> {
    if (this.active) return;
    this.active = true;
    const client = (this.client ??= await WebDriverBiDiClient.connect(this.browserWsUrl, 5000));
    this.stops.push(
      client.onEvent("Target.targetCreated", (params) => void this.attach(((params as { targetInfo: TargetInfo }).targetInfo))),
      client.onEvent("Target.targetInfoChanged", (params) => {
        const info = (params as { targetInfo: TargetInfo }).targetInfo;
        // A tab that was blank and has now navigated to an address worth intercepting.
        if (!this.sessions.has(info.targetId)) void this.attach(info);
      }),
      // A tab that a page opens is held by the browser until its first request can be intercepted: attached by hand after the event, the tab could already be
      // loading its address from the network (and stay on about:blank for as long as that takes) when a busy machine was slow to answer.
      client.onEvent("Target.attachedToTarget", (params) => {
        const p = params as { sessionId: string; targetInfo: TargetInfo; waitingForDebugger?: boolean };
        void this.attachedAutomatically(p.sessionId, p.targetInfo, p.waitingForDebugger === true);
      }),
      client.onEvent("Target.detachedFromTarget", (params) => {
        const { sessionId } = params as { sessionId: string };
        for (const [targetId, id] of this.sessions) if (id === sessionId) this.sessions.delete(targetId);
      }),
      client.onEvent("Fetch.requestPaused", (params, sessionId) => void this.paused(params as PausedEvent, sessionId)),
    );
    await client.send("Target.setDiscoverTargets", { discover: true });
    await client.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }, { exclude: true }] }).catch(() => {});
    const { targetInfos } = await client.send<{ targetInfos: TargetInfo[] }>("Target.getTargets");
    await Promise.all(targetInfos.map((info) => this.attach(info)));
  }

  /** A target the browser attached us to: intercepted first, and let go on only then. Whatever happens, a target that waits is let go. */
  private async attachedAutomatically(sessionId: string, info: TargetInfo, waiting: boolean): Promise<void> {
    const client = this.client;
    if (!client) return;
    try {
      const running = this.attaching.get(info.targetId);
      if (running) await running; // attached by hand at the same moment: that session does the work
      if (this.active && interesting(info) && !this.sessions.has(info.targetId)) {
        const work = (async () => {
          await client.send("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }, { urlPattern: "chrome-extension://*" }] }, 5000, sessionId);
          this.sessions.set(info.targetId, sessionId);
        })().finally(() => this.attaching.delete(info.targetId));
        this.attaching.set(info.targetId, work);
        await work;
      }
    } catch {
      /* the target went away */
    } finally {
      if (waiting) await client.send("Runtime.runIfWaitingForDebugger", {}, 5000, sessionId).catch(() => {});
    }
  }

  /** Attaches to a tab that the runner has just created, and waits until requests of it are being intercepted. */
  async attachNow(targetId: string): Promise<void> {
    if (!this.active || this.sessions.has(targetId)) return;
    await this.attach({ targetId, type: "page", url: "about:blank" });
  }

  private attach(info: TargetInfo): Promise<void> {
    const running = this.attaching.get(info.targetId);
    if (running) return running;
    const client = this.client;
    if (!client || !this.active || !interesting(info) || this.sessions.has(info.targetId)) return Promise.resolve();
    const work = this.attachTo(client, info).finally(() => this.attaching.delete(info.targetId));
    this.attaching.set(info.targetId, work);
    return work;
  }

  /** The flat session of a target, once it is intercepted (used to send it a navigation). */
  sessionFor(targetId: string): string | undefined {
    return this.sessions.get(targetId);
  }

  get connection(): WebDriverBiDiClient | undefined {
    return this.client;
  }

  private async attachTo(client: WebDriverBiDiClient, info: TargetInfo): Promise<void> {
    try {
      const { sessionId } = await client.send<{ sessionId: string }>("Target.attachToTarget", { targetId: info.targetId, flatten: true });
      // Only http and https: the extension's own files and Chrome's pages are not what a test mocks.
      await client.send("Fetch.enable", { patterns: [{ urlPattern: "http://*" }, { urlPattern: "https://*" }, { urlPattern: "chrome-extension://*" }] }, 5000, sessionId);
      this.sessions.set(info.targetId, sessionId);
    } catch {
      /* the target went away while it was being attached */
    }
  }

  private async paused(event: PausedEvent, sessionId: string | undefined): Promise<void> {
    const client = this.client;
    if (!client || !sessionId) return;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(event.request.headers ?? {})) headers[name.toLowerCase()] = String(value);
    const request: RouteRequest = { url: event.request.url, method: event.request.method, headers, postData: event.request.postData, referrerPolicy: event.request.referrerPolicy };
    let decision: RouteDecision;
    try {
      decision = await this.routes.decide(request);
    } catch {
      decision = { kind: "continue" };
    }
    try {
      if (decision.kind === "fulfill") {
        await client.send(
          "Fetch.fulfillRequest",
          { requestId: event.requestId, responseCode: decision.status, responseHeaders: Object.entries(decision.headers).map(([name, value]) => ({ name, value })), body: base64(decision.body) },
          5000,
          sessionId,
        );
      } else if (decision.kind === "abort") {
        await client.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "Failed" }, 5000, sessionId);
      } else {
        await client.send("Fetch.continueRequest", { requestId: event.requestId }, 5000, sessionId);
      }
    } catch {
      /* the page navigated away or closed while the answer was being decided */
    }
  }

  /** Stops intercepting and lets every request that is waiting go to the network. */
  async disable(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    for (const stop of this.stops.splice(0)) stop();
    const client = this.client;
    if (!client) return;
    await Promise.all([...this.sessions.values()].map((sessionId) => client.send("Fetch.disable", {}, 3000, sessionId).catch(() => {})));
    this.sessions.clear();
  }

  async dispose(): Promise<void> {
    await this.disable();
    this.client?.close();
    this.client = undefined;
  }
}

interface PausedEvent {
  requestId: string;
  request: { url: string; method: string; headers?: Record<string, string>; postData?: string; referrerPolicy?: string };
}
