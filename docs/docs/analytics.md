# Analytics (`extkitjs/analytics` / `#analytics`)

ExtKitJS includes a built-in, zero-dependency analytics SDK compatible with **GA4 Measurement Protocol**, **PostHog**, **Umami**, **Moderok**, and custom transports.

## Setup

Import `analytics` from `#analytics` (or `extkitjs/analytics`, or `@wxt-dev/analytics`) and configure your provider once in your background or UI entrypoint:

```ts
import { analytics } from "#analytics";

analytics.configure({
  provider: {
    provider: "posthog",
    apiKey: "phc_your_project_key",
    host: "https://us.i.posthog.com",
  },
});
```

## Supported Providers

* **GA4 Measurement Protocol:** `{ provider: "ga4", measurementId: "G-...", apiSecret: "..." }`
* **PostHog:** `{ provider: "posthog", apiKey: "phc_...", host?: "https://us.i.posthog.com" }`
* **Umami:** `{ provider: "umami", websiteId: "...", host?: "https://cloud.umami.is" }`
* **Moderok:** `{ provider: "moderok", projectId: "...", apiKey?: "..." }`
* **Custom / Multi-provider:** pass `providers: [...]` or `{ provider: "custom", send: async (payload) => { ... } }`

## Tracking Events

```ts
import { analytics } from "#analytics";

await analytics.identify("user_123", { plan: "pro" });
await analytics.page("/popup.html");
await analytics.track("extension_action", { source: "toolbar" });

// Opt-out support
analytics.setEnabled(false);
```
