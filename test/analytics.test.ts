import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { analytics, createAnalytics, type AnalyticsEventPayload } from "../src/analytics";

type Call = { url: string; init: RequestInit; body: any };

function recorder(status = 200) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(null, { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const header = (c: Call, name: string) => new Headers(c.init.headers).get(name);

const g = globalThis as any;
const saved = { browser: g.browser, chrome: g.chrome, location: g.location };
beforeEach(() => {
  g.browser = undefined;
  g.chrome = undefined;
});
afterEach(() => {
  g.browser = saved.browser;
  g.chrome = saved.chrome;
  g.location = saved.location;
});

describe("providers", () => {
  test("ga4: measurement protocol URL, sanitised event name, user id and params", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({ fetch, provider: { provider: "ga4", measurementId: "G-ABC 1", apiSecret: "s&cret" } });
    await client.identify("user-1");
    await client.track("Button Click!", { plan: "pro" });
    expect(calls[1]!.url).toBe("https://www.google-analytics.com/mp/collect?measurement_id=G-ABC%201&api_secret=s%26cret");
    expect(calls[1]!.init.method).toBe("POST");
    expect(header(calls[1]!, "content-type")).toBe("application/json");
    expect(calls[1]!.body.user_id).toBe("user-1");
    expect(calls[1]!.body.client_id).toBeTruthy();
    expect(calls[1]!.body.events).toEqual([{ name: "Button_Click_", params: { plan: "pro" } }]);
  });

  test("ga4: event names are capped at 40 characters and never empty; custom endpoint is honoured", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({
      fetch,
      provider: { provider: "ga4", measurementId: "G-1", apiSecret: "x", endpoint: "https://collect.example/mp" },
    });
    await client.track("x".repeat(60));
    await client.track("");
    expect(calls[0]!.url.startsWith("https://collect.example/mp?")).toBe(true);
    expect(calls[0]!.body.events[0].name).toHaveLength(40);
    expect(calls[1]!.body.events[0].name).toBe("event");
  });

  test("ga4: page views and identifies use GA4's reserved names", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({ fetch, provider: { provider: "ga4", measurementId: "G-1", apiSecret: "x" } });
    await client.page("/pricing", { ref: "ad" });
    await client.identify("u9", { tier: "gold" });
    expect(calls[0]!.body.events[0]).toEqual({ name: "page_view", params: { ref: "ad", page_location: "/pricing" } });
    expect(calls[1]!.body.events[0]).toEqual({ name: "user_identify", params: { tier: "gold" } });
  });

  test("posthog: capture API, distinct id falls back to the client id, trailing slashes trimmed", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({ fetch, provider: { provider: "posthog", apiKey: "phc_1", host: "https://ph.example.com//" } });
    await client.track("signup", { a: 1 });
    await client.identify("u1", { email_domain: "x.com" });
    await client.page("/home");
    const [track, identify, page] = calls.map((c) => c.body);
    expect(calls[0]!.url).toBe("https://ph.example.com/capture/");
    expect(track).toMatchObject({ api_key: "phc_1", event: "signup", properties: { a: 1 } });
    expect(track.distinct_id).toBe(calls[0]!.body.distinct_id);
    expect(identify).toMatchObject({ event: "$identify", distinct_id: "u1" });
    expect(page).toMatchObject({ event: "$pageview", distinct_id: "u1", properties: { $current_url: "/home" } });
    expect(new Date(track.timestamp).toISOString()).toBe(track.timestamp);
  });

  test("posthog: default host is the US cloud", async () => {
    const { calls, fetch } = recorder();
    await createAnalytics({ fetch, provider: { provider: "posthog", apiKey: "k" } }).track("e");
    expect(calls[0]!.url).toBe("https://us.i.posthog.com/capture/");
  });

  test("umami: events carry website id, a path-style url and data; page views use the path as url", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({ fetch, provider: { provider: "umami", websiteId: "w-1" } });
    await client.track("download", { n: 2 });
    await client.page("/docs");
    await client.track("bare");
    expect(calls[0]!.url).toBe("https://cloud.umami.is/api/send");
    expect(calls[0]!.body).toEqual({ type: "event", payload: { website: "w-1", url: "/download", name: "download", data: { n: 2 } } });
    expect(calls[1]!.body.payload.url).toBe("/docs");
    expect(calls[2]!.body.payload.data).toEqual({});
  });

  test("umami: self-hosted host", async () => {
    const { calls, fetch } = recorder();
    await createAnalytics({ fetch, provider: { provider: "umami", websiteId: "w", host: "https://stats.example.org/" } }).track("e");
    expect(calls[0]!.url).toBe("https://stats.example.org/api/send");
  });

  test("moderok: bearer auth only when an api key is set, project id merged into the payload", async () => {
    const { calls, fetch } = recorder();
    await createAnalytics({ fetch, provider: { provider: "moderok", projectId: "p1", apiKey: "k1" } }).track("e", { x: 1 });
    await createAnalytics({ fetch, provider: { provider: "moderok", projectId: "p2", endpoint: "https://m.example/v1/e/" } }).track("e");
    expect(calls[0]!.url).toBe("https://api.moderok.com/v1/events");
    expect(header(calls[0]!, "authorization")).toBe("Bearer k1");
    expect(calls[0]!.body).toMatchObject({ projectId: "p1", type: "track", name: "e", properties: { x: 1 } });
    expect(calls[1]!.url).toBe("https://m.example/v1/e");
    expect(header(calls[1]!, "authorization")).toBeNull();
  });

  test("custom: receives the normalised payload and may be async", async () => {
    const seen: AnalyticsEventPayload[] = [];
    const client = createAnalytics({
      provider: {
        provider: "custom",
        send: async (p) => {
          await Promise.resolve();
          seen.push(p);
        },
      },
    });
    const before = Date.now();
    await client.identify("u1");
    await client.track("t", { k: "v" });
    expect(seen.map((p) => [p.type, p.name, p.userId])).toEqual([
      ["identify", "u1", "u1"],
      ["track", "t", "u1"],
    ]);
    expect(seen[1]!.properties).toEqual({ k: "v" });
    expect(seen[1]!.timestamp).toBeGreaterThanOrEqual(before);
    expect(seen[0]!.clientId).toBe(seen[1]!.clientId);
  });
});

describe("dispatch", () => {
  test("does nothing without providers", async () => {
    const { calls, fetch } = recorder();
    await createAnalytics({ fetch }).track("e");
    expect(calls).toHaveLength(0);
  });

  test("provider and providers are combined and every one gets the event", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({
      fetch,
      provider: { provider: "umami", websiteId: "w" },
      providers: [
        { provider: "posthog", apiKey: "k" },
        { provider: "moderok", projectId: "p" },
      ],
    });
    await client.track("e");
    expect(calls.map((c) => new URL(c.url).host).sort()).toEqual(["api.moderok.com", "cloud.umami.is", "us.i.posthog.com"]);
  });

  test("one failing provider does not stop the others, and the caller never sees the error", async () => {
    const got: string[] = [];
    const client = createAnalytics({
      providers: [
        { provider: "custom", send: () => { throw new Error("boom"); } },
        { provider: "custom", send: (p) => void got.push(p.name) },
      ],
    });
    await expect(client.track("e")).resolves.toBeUndefined();
    expect(got).toEqual(["e"]);
  });

  test("a rejected fetch is swallowed; debug mode logs it without the payload", async () => {
    const warnings: unknown[][] = [];
    const real = console.warn;
    console.warn = (...a: unknown[]) => void warnings.push(a);
    try {
      const failing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
      const quiet = createAnalytics({ fetch: failing, provider: { provider: "umami", websiteId: "w" } });
      await quiet.track("secret-event", { email: "a@b.c" });
      expect(warnings).toHaveLength(0);

      const loud = createAnalytics({ debug: true, fetch: failing, provider: { provider: "umami", websiteId: "w" } });
      await loud.track("secret-event", { email: "a@b.c" });
      expect(warnings).toHaveLength(1);
      expect(String(warnings[0]![0])).toContain("[extkit/analytics]");
      expect(JSON.stringify(warnings[0]!.slice(1))).not.toContain("a@b.c");
      expect(String(warnings[0]![1])).toContain("offline");
    } finally {
      console.warn = real;
    }
  });

  test("debug mode reports a provider's HTTP rejection by status only; quiet mode and success stay silent", async () => {
    const warnings: string[] = [];
    const real = console.warn;
    console.warn = (...a: unknown[]) => void warnings.push(a.map(String).join(" "));
    try {
      const bad = recorder(403);
      const good = recorder(204);
      const provider = { provider: "ga4", measurementId: "G-1", apiSecret: "TOPSECRET" } as const;
      await createAnalytics({ fetch: bad.fetch, provider }).track("e", { email: "a@b.c" });
      await createAnalytics({ debug: true, fetch: good.fetch, provider }).track("e");
      expect(warnings).toEqual([]);

      await createAnalytics({ debug: true, fetch: bad.fetch, provider }).track("e", { email: "a@b.c" });
      expect(warnings).toEqual(["[extkit/analytics] ga4 rejected the event (HTTP 403)"]);
      expect(warnings.join()).not.toContain("TOPSECRET");
      expect(warnings.join()).not.toContain("a@b.c");
    } finally {
      console.warn = real;
    }
  });

  test("falls back to globalThis.fetch when none is configured", async () => {
    const { calls, fetch } = recorder();
    const real = globalThis.fetch;
    globalThis.fetch = fetch;
    try {
      await createAnalytics({ provider: { provider: "umami", websiteId: "w" } }).track("e");
    } finally {
      globalThis.fetch = real;
    }
    expect(calls).toHaveLength(1);
  });
});

describe("enabling and configuring", () => {
  test("disabled clients send nothing; setEnabled and configure switch them back on", async () => {
    const { calls, fetch } = recorder();
    const client = createAnalytics({ fetch, enabled: false, provider: { provider: "umami", websiteId: "w" } });
    expect(client.isEnabled()).toBe(false);
    await client.track("a");
    await client.page("/a");
    expect(calls).toHaveLength(0);

    client.setEnabled(true);
    expect(client.isEnabled()).toBe(true);
    await client.track("b");
    expect(calls).toHaveLength(1);

    client.configure({ enabled: false });
    expect(client.isEnabled()).toBe(false);
    await client.track("c");
    expect(calls).toHaveLength(1);
  });

  test("identify while disabled sends nothing and is not remembered for later events", async () => {
    const seen: AnalyticsEventPayload[] = [];
    const client = createAnalytics({
      enabled: false,
      provider: { provider: "custom", send: (p) => void seen.push(p) },
    });
    await client.identify("private-user");
    expect(seen).toHaveLength(0);
    client.setEnabled(true);
    await client.track("after");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.userId).toBeUndefined();
    await client.identify("public-user");
    await client.track("later");
    expect(seen.at(-1)!.userId).toBe("public-user");
  });

  test("configure merges: new providers replace old ones, other settings are kept", async () => {
    const a = recorder();
    const b = recorder();
    const client = createAnalytics({ fetch: a.fetch, provider: { provider: "umami", websiteId: "w" } });
    client.configure({ fetch: b.fetch });
    await client.track("e");
    expect(a.calls).toHaveLength(0);
    expect(b.calls).toHaveLength(1);

    const seen: string[] = [];
    client.configure({ provider: { provider: "custom", send: (p) => void seen.push(p.name) } });
    await client.track("again");
    expect(seen).toEqual(["again"]);
    expect(b.calls).toHaveLength(1);
  });

  test("the default export is a shared, initially silent client", async () => {
    expect(analytics.isEnabled()).toBe(true);
    await expect(analytics.track("noop")).resolves.toBeUndefined();
  });
});

describe("page()", () => {
  test("defaults to location.pathname, then to /", async () => {
    const seen: string[] = [];
    const client = createAnalytics({ provider: { provider: "custom", send: (p) => void seen.push(p.name) } });
    g.location = { pathname: "/from/location" };
    await client.page();
    g.location = undefined;
    await client.page();
    await client.page("/explicit");
    expect(seen).toEqual(["/from/location", "/", "/explicit"]);
  });
});

describe("client id", () => {
  function storage(initial: Record<string, unknown> = {}, style: "callback" | "promise" | "both" = "both") {
    const data: Record<string, unknown> = { ...initial };
    const sets: Array<Record<string, unknown>> = [];
    const api = {
      storage: {
        local: {
          get(keys: string[], cb?: (items: Record<string, unknown>) => void) {
            const out = Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
            if (style !== "promise") cb?.(out);
            if (style !== "callback") return Promise.resolve(out);
            return undefined;
          },
          set(items: Record<string, unknown>) {
            sets.push(items);
            Object.assign(data, items);
          },
        },
      },
    };
    return { api, data, sets };
  }

  const clientIds = async (n: number, make: () => ReturnType<typeof createAnalytics>) => {
    const ids: string[] = [];
    const client = make();
    client.configure({ provider: { provider: "custom", send: (p) => void ids.push(p.clientId) } });
    for (let i = 0; i < n; i++) await client.track("e");
    return ids;
  };

  test("a stored id is reused", async () => {
    const s = storage({ __extkit_analytics_client_id: "stored-id" });
    g.chrome = s.api;
    expect(await clientIds(2, () => createAnalytics())).toEqual(["stored-id", "stored-id"]);
    expect(s.sets).toHaveLength(0);
  });

  for (const style of ["callback", "promise", "both"] as const) {
    test(`a new id is generated once and persisted (${style} style storage API)`, async () => {
      const s = storage({}, style);
      g.browser = s.api;
      const [first, second] = await clientIds(2, () => createAnalytics());
      expect(first).toBeTruthy();
      expect(second).toBe(first!);
      expect(s.sets).toEqual([{ __extkit_analytics_client_id: first! }]);
      // A fresh client in the same profile picks the same id back up.
      expect((await clientIds(1, () => createAnalytics()))[0]).toBe(first!);
    });
  }

  test("a storage failure still yields a usable id", async () => {
    g.chrome = { storage: { local: { get: () => { throw new Error("denied"); }, set() {} } } };
    const ids = await clientIds(2, () => createAnalytics());
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]!);
  });

  test("without any storage API ids are random per client but stable within one", async () => {
    const a = await clientIds(2, () => createAnalytics());
    const b = await clientIds(1, () => createAnalytics());
    expect(a[0]).toBe(a[1]!);
    expect(b[0]).not.toBe(a[0]!);
  });

  test("falls back to a time-based id when crypto.randomUUID is unavailable", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      const [id] = await clientIds(1, () => createAnalytics());
      expect(id).toMatch(/^[a-z0-9]+-[a-z0-9]+$/);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor);
    }
  });
});
