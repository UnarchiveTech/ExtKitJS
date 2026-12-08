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
  userId?: string;
  clientId: string;
  properties?: Record<string, unknown>;
  timestamp: number;
}

export interface AnalyticsConfig {
  enabled?: boolean;
  debug?: boolean;
  providers?: AnalyticsProviderConfig[];
  provider?: AnalyticsProviderConfig;
  fetch?: typeof globalThis.fetch;
}

export interface AnalyticsClient {
  configure(config: AnalyticsConfig): void;
  track(event: string, properties?: Record<string, unknown>): Promise<void>;
  identify(userId: string, traits?: Record<string, unknown>): Promise<void>;
  page(path?: string, properties?: Record<string, unknown>): Promise<void>;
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

async function resolveClientId(cached?: string): Promise<string> {
  if (cached) return cached;
  const api = (globalThis as any).browser ?? (globalThis as any).chrome;
  try {
    if (api?.storage?.local?.get) {
      const res = await new Promise<Record<string, any>>((resolve) => {
        try {
          const maybePromise = api.storage.local.get([CLIENT_ID_KEY], (items: any) => resolve(items || {}));
          if (maybePromise && typeof maybePromise.then === "function") {
            maybePromise.then((items: any) => resolve(items || {}), () => resolve({}));
          }
        } catch {
          resolve({});
        }
      });
      if (typeof res?.[CLIENT_ID_KEY] === "string" && res[CLIENT_ID_KEY]) {
        return res[CLIENT_ID_KEY];
      }
      const next = randomId();
      try {
        api.storage.local.set?.({ [CLIENT_ID_KEY]: next });
      } catch {}
      return next;
    }
  } catch {}
  return randomId();
}

async function sendToProvider(
  cfg: AnalyticsProviderConfig,
  payload: AnalyticsEventPayload,
  fetchImpl: typeof globalThis.fetch,
): Promise<void> {
  if (cfg.provider === "custom") {
    await cfg.send(payload);
    return;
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
    await fetchImpl(url, {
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
    return;
  }

  if (cfg.provider === "posthog") {
    const host = (cfg.host || "https://us.i.posthog.com").replace(/\/+$/, "");
    const event =
      payload.type === "identify"
        ? "$identify"
        : payload.type === "page"
          ? "$pageview"
          : payload.name;
    await fetchImpl(`${host}/capture/`, {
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
    return;
  }

  if (cfg.provider === "umami") {
    const host = (cfg.host || "https://cloud.umami.is").replace(/\/+$/, "");
    await fetchImpl(`${host}/api/send`, {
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
    return;
  }

  if (cfg.provider === "moderok") {
    const endpoint = (cfg.endpoint || "https://api.moderok.com/v1/events").replace(/\/+$/, "");
    await fetchImpl(endpoint, {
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
}

export function createAnalytics(initialConfig: AnalyticsConfig = {}): AnalyticsClient {
  let config: AnalyticsConfig = { enabled: true, ...initialConfig };
  let enabled = initialConfig.enabled ?? true;
  let currentUserId: string | undefined;
  let cachedClientId: string | undefined;

  const dispatch = async (
    type: AnalyticsEventPayload["type"],
    name: string,
    properties?: Record<string, unknown>,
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
          await sendToProvider(p, payload, fetchImpl);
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
    async track(event: string, properties?: Record<string, unknown>) {
      await dispatch("track", event, properties);
    },
    async identify(userId: string, traits?: Record<string, unknown>) {
      currentUserId = userId;
      await dispatch("identify", userId, traits);
    },
    async page(path?: string, properties?: Record<string, unknown>) {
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

export const analytics: AnalyticsClient = createAnalytics();
