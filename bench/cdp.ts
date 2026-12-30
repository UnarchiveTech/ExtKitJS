/**
 * A small Chrome DevTools Protocol client for the runtime benchmark: one browser-level WebSocket, flattened target
 * sessions, and event listeners. (`src/browsers/bidi.ts` has no events or sessions.)
 */
export type CdpEvent = { method: string; params: Record<string, any>; sessionId?: string };

export class Cdp {
  private id = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<(e: CdpEvent) => void>();

  private constructor(private ws: WebSocket) {
    ws.onmessage = (msg) => {
      const data = JSON.parse(String(msg.data));
      if (data.id !== undefined) {
        const p = this.pending.get(data.id);
        if (!p) return;
        this.pending.delete(data.id);
        if (data.error) p.reject(new Error(`${data.error.message}${data.error.data ? ` (${data.error.data})` : ""}`));
        else p.resolve(data.result);
      } else if (data.method) {
        for (const l of this.listeners) l(data);
      }
    };
  }

  static async connect(port: number, timeoutMs = 10_000): Promise<Cdp> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const meta = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string };
        const ws = new WebSocket(meta.webSocketDebuggerUrl);
        await new Promise<void>((resolve, reject) => {
          ws.onopen = () => resolve();
          ws.onerror = () => reject(new Error("CDP socket failed"));
        });
        return new Cdp(ws);
      } catch {
        await Bun.sleep(100);
      }
    }
    throw new Error("Chrome did not expose a DevTools endpoint in time");
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = ++this.id;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(listener: (e: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves with the first event for which `match` returns true. */
  waitFor(match: (e: CdpEvent) => boolean, timeoutMs = 10_000): Promise<CdpEvent> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Timed out waiting for a DevTools event"));
      }, timeoutMs);
      const off = this.on((e) => {
        if (!match(e)) return;
        clearTimeout(timer);
        off();
        resolve(e);
      });
    });
  }

  async attach(targetId: string): Promise<string> {
    const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    return sessionId;
  }

  async evaluate<T = unknown>(sessionId: string, expression: string): Promise<T> {
    const r = await this.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string | undefined }; text?: string } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "evaluate failed");
    return r.result.value as T;
  }

  close(): void {
    this.ws.close();
  }
}
