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
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          type?: string;
          result?: unknown;
          error?: string;
          message?: string;
        };
        if (typeof msg.id === "number") {
          const waiter = this.pending.get(msg.id);
          if (!waiter) return;
          this.pending.delete(msg.id);
          if (msg.type === "error") {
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
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async installExtension(data: BiDiExtensionInstallParams): Promise<{ extension: string }> {
    return this.send<{ extension: string }>("webExtension.install", {
      extensionData: {
        type: data.type,
        value: data.value,
      },
    });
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
    this.ws.close();
  }
}
