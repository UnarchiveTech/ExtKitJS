export interface BiDiExtensionInstallParams {
  type: "path" | "archivePath" | "base64";
  value: string;
}

/**
 * Minimal W3C WebDriver BiDi WebSocket client implementing `webExtension.install`
 * and `webExtension.uninstall` over Bun's native `WebSocket`.
 */
export class WebDriverBiDiClient {
  private ws: WebSocket;
  private nextId = 1;
  /** Set when `session.new` is sent on this connection: a busy Firefox can create the session after the wait for the answer is over, so success is not what counts. */
  private sessionStarted = false;
  private listeners = new Map<string, Set<(params: unknown, sessionId?: string) => void>>();
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number | undefined;
          /** A protocol event (no id): `Runtime.executionContextCreated`, for example. */
          method?: string;
          params?: unknown;
          /** Chrome: the flat session an event or an answer belongs to. */
          sessionId?: string;
          type?: string;
          result?: unknown;
          error?: string | { code?: number; message?: string };
          message?: string;
        };
        if (typeof msg.id !== "number" && typeof msg.method === "string") {
          for (const cb of this.listeners.get(msg.method) ?? []) cb(msg.params, msg.sessionId);
          return;
        }
        if (typeof msg.id === "number") {
          const waiter = this.pending.get(msg.id);
          if (!waiter) return;
          this.pending.delete(msg.id);
          if (msg.error && typeof msg.error === "object") {
            // Chrome DevTools Protocol error reply: `{ id, error: { code, message } }`.
            waiter.reject(new Error(`cdp_error: ${msg.error.message ?? "unknown"}`));
          } else if (msg.type === "error") {
            waiter.reject(new Error(`${msg.error ?? "bidi_error"}: ${msg.message ?? ""}`));
          } else {
            waiter.resolve(msg.result);
          }
        }
      } catch {
        // Ignore malformed frames
      }
    };
    this.ws.onerror = () => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error("WebDriver BiDi WebSocket error"));
      }
      this.pending.clear();
    };
    this.ws.onclose = () => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error("WebDriver BiDi WebSocket closed"));
      }
      this.pending.clear();
    };
  }

  /** Calls `cb` for every protocol event named `method` (with the flat session it came from, in Chrome). Returns a function that stops it. */
  onEvent(method: string, cb: (params: unknown, sessionId?: string) => void): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(cb);
    this.listeners.set(method, set);
    return () => set.delete(cb);
  }

  static connect(wsUrl: string, timeoutMs = 5000): Promise<WebDriverBiDiClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out connecting to WebDriver BiDi at ${wsUrl}`));
      }, timeoutMs);

      ws.onopen = () => {
        clearTimeout(timer);
        resolve(new WebDriverBiDiClient(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`Failed to connect to WebDriver BiDi at ${wsUrl}`));
      };
    });
  }

  send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 5000,
    /** Chrome: send the command to this flat session (a tab or a worker attached with `Target.attachToTarget`). */
    sessionId?: string,
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`WebDriver BiDi request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      if (method === "session.new") this.sessionStarted = true;
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /**
   * `webExtension.install`. The spec names the field by type: `path` for an unpacked folder or an archive on disk
   * (`type: "path"` / `"archivePath"`), `value` only for a base64 archive. Firefox rejects a `value` on a path install.
   */
  async installExtension(data: BiDiExtensionInstallParams): Promise<{ extension: string }> {
    const extensionData =
      data.type === "base64" ? { type: data.type, value: data.value } : { type: data.type, path: data.value };
    return this.send<{ extension: string }>("webExtension.install", { extensionData });
  }

  async uninstallExtension(extensionId: string): Promise<void> {
    await this.send("webExtension.uninstall", { extension: extensionId });
  }

  async newSession(capabilities: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.send<Record<string, unknown>>("session.new", { capabilities });
  }

  async subscribe(events: string[], contexts?: string[]): Promise<Record<string, unknown>> {
    return this.send<Record<string, unknown>>("session.subscribe", {
      events,
      ...(contexts ? { contexts } : {}),
    });
  }

  async browsingContextNavigate(
    context: string,
    url: string,
    wait: "none" | "interactive" | "complete" = "complete",
  ): Promise<Record<string, unknown>> {
    return this.send<Record<string, unknown>>("browsingContext.navigate", { context, url, wait });
  }

  async captureScreenshot(context: string): Promise<{ data: string }> {
    return this.send<{ data: string }>("browsingContext.captureScreenshot", { context });
  }

  async scriptEvaluate(
    target: { context: string; sandbox?: string },
    expression: string,
    awaitPromise = true,
  ): Promise<Record<string, unknown>> {
    return this.send<Record<string, unknown>>("script.evaluate", {
      target,
      expression,
      awaitPromise,
    });
  }

  async getCookies(filter?: Record<string, unknown>): Promise<{ cookies: unknown[] }> {
    return this.send<{ cookies: unknown[] }>("storage.getCookies", filter ? { filter } : {});
  }

  close(): void {
    for (const waiter of this.pending.values()) {
      waiter.reject(new Error("WebDriver BiDi connection closed"));
    }
    this.pending.clear();
    const ws = this.ws;
    // Firefox keeps a BiDi session after its socket closes, and allows only one at a time, so a client that left without
    // ending its session locked every later client out ("Maximum number of active sessions"). End it first.
    if (this.sessionStarted && ws.readyState === WebSocket.OPEN) {
      this.sessionStarted = false;
      const finish = () => ws.close();
      ws.onmessage = finish;
      setTimeout(finish, 500).unref?.();
      try {
        ws.send(JSON.stringify({ id: this.nextId++, method: "session.end", params: {} }));
      } catch {
        finish();
      }
      return;
    }
    ws.close();
  }
}
