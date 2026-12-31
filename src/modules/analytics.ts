// `extkitjs/modules/analytics`: configure the analytics client once, in `extkit.config.ts`.
import { addDefine, isDevelopment, mergeManifest } from "../modules";
import type { AnalyticsConfig, AnalyticsProviderConfig } from "../analytics";
import type { ExtkitModule } from "../types";

/** A provider that can be written into the build: everything except `custom`, whose `send` is a function. */
export type BuildTimeAnalyticsProvider = Exclude<AnalyticsProviderConfig, { provider: "custom" }>;

export interface AnalyticsModuleOptions {
  providers: BuildTimeAnalyticsProvider[];
  /** Log delivery problems to the console. Default `false`. */
  debug?: boolean | undefined;
  /** Master switch. Default `true`. */
  enabled?: boolean;
  /** Send events from `extkit dev` builds. Default `false`, so your own testing does not count. */
  enabledInDevelopment?: boolean;
  /**
   * Also request the providers' hosts as host permissions. Default `false`: analytics services accept cross-origin
   * requests, and a host permission makes the browser warn users at install time.
   */
  hostPermissions?: boolean;
}

/** Name of the compile-time constant `extkitjs/analytics` reads its starting configuration from. */
export const ANALYTICS_DEFINE = "__EXTKIT_ANALYTICS__";

const REQUIRED: Record<BuildTimeAnalyticsProvider["provider"], string[]> = {
  ga4: ["measurementId", "apiSecret"],
  posthog: ["apiKey"],
  umami: ["websiteId"],
  moderok: ["projectId"],
};
/** The note about the GA4 secret is printed once per run, however many builds it makes. */
let ga4NoteShown = false;
const DEFAULT_HOST: Record<BuildTimeAnalyticsProvider["provider"], string> = {
  ga4: "https://www.google-analytics.com",
  posthog: "https://us.i.posthog.com",
  umami: "https://cloud.umami.is",
  moderok: "https://api.moderok.com",
};

function originOf(provider: BuildTimeAnalyticsProvider): string {
  const raw =
    provider.provider === "ga4" || provider.provider === "moderok"
      ? (provider.endpoint ?? DEFAULT_HOST[provider.provider])
      : (provider.host ?? DEFAULT_HOST[provider.provider]);
  try {
    return new URL(raw).origin;
  } catch {
    throw new Error(`The ${provider.provider} endpoint "${raw}" is not a valid URL.`);
  }
}

/** Checks the options (never echoing a key or secret in a message) and returns the provider list. */
export function validateProviders(providers: unknown): BuildTimeAnalyticsProvider[] {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new Error("`providers` needs at least one provider, for example { provider: \"umami\", websiteId: \"...\" }.");
  }
  return providers.map((p, i) => {
    const name = (p as { provider?: string } | null)?.provider;
    if (name === "custom") {
      throw new Error(
        `providers[${i}] is a custom provider; its \`send\` function cannot be written into the build. Call analytics.configure({ providers: [{ provider: "custom", send }] }) at runtime instead.`,
      );
    }
    if (!name || !(name in REQUIRED)) {
      throw new Error(`providers[${i}].provider must be one of ${Object.keys(REQUIRED).join(", ")}.`);
    }
    if (name === "ga4" && !ga4NoteShown) {
      ga4NoteShown = true;
      console.warn("[extkit] analytics: the GA4 apiSecret is written into the extension's code, so anyone can read it and send events to your property. Use a secret made for this extension only.");
    }
    for (const field of REQUIRED[name as keyof typeof REQUIRED]) {
      const value = (p as unknown as Record<string, unknown>)[field];
      if (typeof value !== "string" || !value.trim()) throw new Error(`providers[${i}] (${name}) needs \`${field}\`.`);
    }
    return p as BuildTimeAnalyticsProvider;
  });
}

/**
 * Bakes the provider settings into the build, so `import { analytics } from "extkitjs/analytics"` is ready to use in
 * any entrypoint, and adds the `storage` permission the client uses to remember an anonymous id.
 *
 * Keys and secrets end up in the extension's code, as they do with any client-side analytics; use keys that are
 * meant to be public (a GA4 Measurement Protocol secret, a PostHog project key, a Umami website id).
 */
export function analyticsModule(options: AnalyticsModuleOptions): ExtkitModule {
  return {
    name: "extkitjs/modules/analytics",
    setup(config) {
      const providers = validateProviders(options.providers);
      const baked: AnalyticsConfig = {
        providers,
        enabled: (options.enabled ?? true) && (isDevelopment(config) ? Boolean(options.enabledInDevelopment) : true),
        ...(options.debug ? { debug: true } : {}),
      };
      addDefine(config, ANALYTICS_DEFINE, JSON.stringify(baked));
      const hosts = options.hostPermissions ? [...new Set(providers.map((p) => `${originOf(p)}/*`))] : [];
      mergeManifest(config, {
        permissions: config.manifestVersion === 2 ? ["storage", ...hosts] : ["storage"],
        ...(config.manifestVersion === 3 && hosts.length > 0 ? { host_permissions: hosts } : {}),
      });
    },
  };
}

export default analyticsModule;
