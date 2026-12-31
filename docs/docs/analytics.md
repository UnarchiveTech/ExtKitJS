# Analytics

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

## Keys end up in the extension

The provider settings are written into the extension's code, so anyone who unpacks the zip or the installed extension can read them. That is how client-side analytics works everywhere; the rule is to use keys that are meant to be public: a PostHog project key (`phc_...`), a Umami website id, a Moderok project id. The GA4 `apiSecret` is the weak one: with it, anyone can send events to your property and skew the numbers. Create a GA4 secret only for this extension, never reuse one, and rotate it if the numbers look wrong. Never put a key that can read data (a personal or server key) here. extkit prints a note about the GA4 secret on each build.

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
