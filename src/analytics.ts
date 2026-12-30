/**
 * Built-in privacy-friendly analytics SDK (`extkitjs/analytics`, `#analytics`, `@wxt-dev/analytics`).
 * Supports GA4 Measurement Protocol, PostHog, Umami, Moderok, and custom transports.
 */

export type AnalyticsProviderConfig =
  | {
      provider: "ga4";
      measurementId: string;
      apiSecret: string;
      endpoint?: string;
    }
  | {
      provider: "posthog";
      apiKey: string;
      host?: string;
    }
  | {
      provider: "umami";
      websiteId: string;
      host?: string;
    }
  | {
      provider: "moderok";
      projectId: string;
      apiKey?: string;
      endpoint?: string;
    }
  | {
      provider: "custom";
      send: (payload: AnalyticsEventPayload) => Promise<void> | void;
    };

export interface AnalyticsEventPayload {
  type: "track" | "identify" | "page";
  name: string;
  userId?: string | undefined;
  clientId: string;
  properties?: Record<string, unknown> | undefined;
  timestamp: number;
}

export interface AnalyticsConfig {
  enabled?: boolean;
  debug?: boolean | undefined;
  providers?: AnalyticsProviderConfig[];
  provider?: AnalyticsProviderConfig;
  fetch?: typeof globalThis.fetch;
}

export interface AnalyticsClient {
  configure(config: AnalyticsConfig): void;
  track(event: string, properties?: Record<string, unknown> | undefined): Promise<void>;
  identify(userId: string, traits?: Record<string, unknown>): Promise<void>;
  page(path?: string, properties?: Record<string, unknown> | undefined): Promise<void>;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
}

const CLIENT_ID_KEY = "__extkit_analytics_client_id";

function randomId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The slice of `browser.storage.local` used here; Chrome takes a callback, Firefox returns a promise, MV3 Chrome does both. */
interface StorageLocalLike {
  get(keys: string[], callback?: (items: Record<string, unknown>) => void): unknown;
  set?(items: Record<string, unknown>): unknown;
}
type ExtensionApiLike = { storage?: { local?: StorageLocalLike } };

async function resolveClientId(cached?: string): Promise<string> {
  if (cached) return cached;
  const root = globalThis as { browser?: ExtensionApiLike | undefined; chrome?: ExtensionApiLike | undefined };
  const api = root.browser ?? root.chrome;
  try {
    const local = api?.storage?.local;
    if (local?.get) {
      const res = await new Promise<Record<string, unknown>>((resolve) => {
        try {
          const maybePromise = local.get([CLIENT_ID_KEY], (items) => resolve(items || {}));
          if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
            (maybePromise as Promise<Record<string, unknown>>).then((items) => resolve(items || {}), () => resolve({}));
          }
        } catch {
          resolve({});
        }
      });
      const stored = res?.[CLIENT_ID_KEY];
      if (typeof stored === "string" && stored) return stored;
      const next = randomId();
      try {
        local.set?.({ [CLIENT_ID_KEY]: next });
      } catch { /* ignore */ }
      return next;
    }
  } catch { /* ignore */ }
  return randomId();
}

async function sendToProvider(
  cfg: AnalyticsProviderConfig,
  payload: AnalyticsEventPayload,
  fetchImpl: typeof globalThis.fetch,
): Promise<Response | undefined> {
  if (cfg.provider === "custom") {
    await cfg.send(payload);
    return undefined;
  }

  if (cfg.provider === "ga4") {
    const base = cfg.endpoint || "https://www.google-analytics.com/mp/collect";
    const url = `${base}?measurement_id=${encodeURIComponent(cfg.measurementId)}&api_secret=${encodeURIComponent(cfg.apiSecret)}`;
    const eventName =
      payload.type === "page"
        ? "page_view"
        : payload.type === "identify"
          ? "user_identify"
          : payload.name.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 40) || "event";
    return fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: payload.clientId,
        ...(payload.userId ? { user_id: payload.userId } : {}),
        events: [
          {
            name: eventName,
            params: {
              ...(payload.properties || {}),
              ...(payload.type === "page" ? { page_location: payload.name } : {}),
            },
          },
        ],
      }),
    });
  }

  if (cfg.provider === "posthog") {
    const host = (cfg.host || "https://us.i.posthog.com").replace(/\/+$/, "");
    const event =
      payload.type === "identify"
        ? "$identify"
        : payload.type === "page"
          ? "$pageview"
          : payload.name;
    return fetchImpl(`${host}/capture/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: cfg.apiKey,
        event,
        distinct_id: payload.userId || payload.clientId,
        properties: {
          ...(payload.properties || {}),
          ...(payload.type === "page" ? { $current_url: payload.name } : {}),
        },
        timestamp: new Date(payload.timestamp).toISOString(),
      }),
    });
  }

  if (cfg.provider === "umami") {
    const host = (cfg.host || "https://cloud.umami.is").replace(/\/+$/, "");
    return fetchImpl(`${host}/api/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "event",
        payload: {
          website: cfg.websiteId,
          url: payload.type === "page" ? payload.name : `/${payload.name}`,
          name: payload.name,
          data: payload.properties || {},
        },
      }),
    });
  }

  if (cfg.provider === "moderok") {
    const endpoint = (cfg.endpoint || "https://api.moderok.com/v1/events").replace(/\/+$/, "");
    return fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify({
        projectId: cfg.projectId,
        ...payload,
      }),
    });
  }

  return undefined;
}

export function createAnalytics(initialConfig: AnalyticsConfig = {}): AnalyticsClient {
  let config: AnalyticsConfig = { enabled: true, ...initialConfig };
  let enabled = initialConfig.enabled ?? true;
  let currentUserId: string | undefined;
  let cachedClientId: string | undefined;

  const dispatch = async (
    type: AnalyticsEventPayload["type"],
    name: string,
    properties?: Record<string, unknown> | undefined,
  ): Promise<void> => {
    if (!enabled) return;
    const providers = [
      ...(config.provider ? [config.provider] : []),
      ...(config.providers || []),
    ];
    if (providers.length === 0) return;

    cachedClientId = await resolveClientId(cachedClientId);
    const payload: AnalyticsEventPayload = {
      type,
      name,
      userId: currentUserId,
      clientId: cachedClientId,
      properties,
      timestamp: Date.now(),
    };
    const fetchImpl = config.fetch ?? globalThis.fetch;
    await Promise.all(
      providers.map(async (p) => {
        try {
          const res = await sendToProvider(p, payload, fetchImpl);
          // fetch only rejects on network errors; a wrong key or endpoint comes back as a 4xx/5xx. Log the status
          // (never the payload) so a misconfigured provider is visible while debugging.
          if (res && res.ok === false && config.debug) {
            console.warn(`[extkit/analytics] ${p.provider} rejected the event (HTTP ${res.status})`);
          }
        } catch (err) {
          if (config.debug) {
            console.warn("[extkit/analytics] delivery error:", err);
          }
        }
      }),
    );
  };

  return {
    configure(next: AnalyticsConfig) {
      config = { ...config, ...next };
      if (typeof next.enabled === "boolean") enabled = next.enabled;
    },
    async track(event: string, properties?: Record<string, unknown> | undefined) {
      await dispatch("track", event, properties);
    },
    async identify(userId: string, traits?: Record<string, unknown>) {
      // A disabled client keeps no identity: nothing is stored that could be sent after it is switched on later.
      if (enabled) currentUserId = userId;
      await dispatch("identify", userId, traits);
    },
    async page(path?: string, properties?: Record<string, unknown> | undefined) {
      const target =
        path ?? (typeof globalThis.location?.pathname === "string" ? globalThis.location.pathname : "/");
      await dispatch("page", target, properties);
    },
    setEnabled(next: boolean) {
      enabled = next;
    },
    isEnabled() {
      return enabled;
    },
  };
}

/** Set by the `extkitjs/modules/analytics` module: the configuration baked into the build, as a `define`. */
declare const __EXTKIT_ANALYTICS__: AnalyticsConfig | undefined;

/** The shared client. With the analytics module in `extkit.config.ts` it starts configured; otherwise call `configure`. */
export const analytics: AnalyticsClient = createAnalytics(
  typeof __EXTKIT_ANALYTICS__ !== "undefined" ? __EXTKIT_ANALYTICS__ : undefined,
);
