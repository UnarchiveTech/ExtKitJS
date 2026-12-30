import { basename, join, relative } from "node:path";
import type { BrowserTarget, DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";

const VENDOR_KEY_RE = /^__([a-z0-9|-]+)__(.+)$/i;

function matchesVendor(vendorList: string[], browser: BrowserTarget): boolean {
  for (const raw of vendorList) {
    const v = raw.trim().toLowerCase();
    if (!v) continue;
    if (v === browser) return true;
    if (v === "firefox" && (browser === "firefox-android" || browser === "ladybird")) return true;
  }
  return false;
}

/**
 * Resolves inline vendor-prefixed manifest keys such as `__chrome__key` or `__chrome|edge__key`.
 * Matching vendor keys unwrap and override base keys; non-matching vendor keys are stripped.
 */
export function resolveVendorManifestKeys<T>(value: T, browser: BrowserTarget): T {
  if (Array.isArray(value)) {
    return value.map((item) => resolveVendorManifestKeys(item, browser)) as T;
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const vendorOverrides: Array<[string, unknown]> = [];

  for (const [key, rawVal] of Object.entries(src)) {
    const m = VENDOR_KEY_RE.exec(key);
    if (!m) {
      out[key] = resolveVendorManifestKeys(rawVal, browser);
      continue;
    }
    const vendors = m[1]!.split("|");
    const targetKey = m[2]!;
    if (matchesVendor(vendors, browser)) {
      vendorOverrides.push([targetKey, resolveVendorManifestKeys(rawVal, browser)]);
    }
  }
  for (const [k, v] of vendorOverrides) {
    out[k] = v;
  }
  return out as T;
}

/**
 * Directive-level Content Security Policy builder & merger.
 */
export class ContentSecurityPolicy {
  private directives = new Map<string, Set<string>>();

  constructor(initial = "script-src 'self'; object-src 'self'") {
    for (const part of initial.split(";")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const [name, ...values] = trimmed.split(/\s+/);
      if (name) this.directives.set(name, new Set(values));
    }
  }

  add(directive: string, ...values: string[]): this {
    let set = this.directives.get(directive);
    if (!set) {
      set = new Set();
      this.directives.set(directive, set);
    }
    for (const v of values) set.add(v);
    return this;
  }

  toString(): string {
    return [...this.directives.entries()]
      .map(([k, v]) => (v.size > 0 ? `${k} ${[...v].join(" ")}` : k))
      .join("; ");
  }
}

export interface BuiltContentOutput {
  entry: DiscoveredEntrypoint;
  js: string[];
  css: string[];
  assets: string[];
}

export interface ManifestBuildInputs {
  config: ResolvedExtkitConfig;
  backgroundFile?: string | undefined;
  /** The background is an ES module, so the manifest says `"type": "module"`. A classic script (an IIFE) leaves it out. Default: true. */
  backgroundModule?: boolean | undefined;
  htmlFiles: Partial<
    Record<"popup" | "options" | "sidepanel" | "newtab" | "devtools" | "sandbox" | "offscreen", string>
  >;
  unlistedHtmlFiles?: string[];
  unlistedJsFiles?: string[];
  contentOutputs: BuiltContentOutput[];
  icons?: Record<string, string> | undefined;
  defaultLocale?: string | undefined;
  hasWasm?: boolean;
  isDev?: boolean;
  /**
   * Dev builds for Chromium: the content scripts are left out of the manifest and registered at run time by the dev
   * client (see `devContentRegistrations`), so saving one needs no extension reload and no open extension page is closed.
   */
  dynamicContentScripts?: boolean;
  devKey?: string | undefined;
  dnrRuleResources?: Array<{ id: string; enabled: boolean; path: string }>;
  pkgMeta: { name?: string | undefined; version?: string; description?: string | undefined };
}

/** Where a dev build lists the content scripts the dev client registers at run time (next to the manifest). */
export const DEV_CONTENT_REGISTRATIONS_FILE = "extkit-content-scripts.json";

/** A content script as `chrome.scripting.registerContentScripts` takes it. */
export interface DevContentRegistration {
  id: string;
  js: string[];
  css?: string[];
  matches: string[];
  excludeMatches?: string[];
  allFrames?: boolean;
  runAt?: string;
  world?: string;
  matchOriginAsFallback?: boolean;
}

/**
 * Whether every content script of a dev build can be registered at run time. The registration API has no
 * `include_globs` and no `match_about_blank`; a build that uses either keeps its content scripts in the manifest.
 */
export function canRegisterContentScripts(contentOutputs: ManifestBuildInputs["contentOutputs"]): boolean {
  const scripts = contentOutputs.filter(({ entry }) => entry.registration !== "runtime");
  return (
    scripts.length > 0 &&
    scripts.every(({ entry }) => !entry.includeGlobs?.length && entry.matchAboutBlank === undefined && Boolean(entry.matches?.length))
  );
}

/** The registrations for a dev build, the same scripts and options the manifest would have listed. */
export function devContentRegistrations(config: ResolvedExtkitConfig, contentOutputs: ManifestBuildInputs["contentOutputs"]): DevContentRegistration[] {
  return contentOutputs
    .filter(({ entry }) => entry.registration !== "runtime")
    .map(({ entry, js, css }) => {
      const includeCss = entry.cssInjectionMode !== "ui" && entry.cssInjectionMode !== "manual" && css.length > 0;
      return {
        id: `extkit-dev-${entry.name}`,
        js: js.map((f) => toRel(config.outDir, f)),
        ...(includeCss ? { css: css.map((f) => toRel(config.outDir, f)) } : {}),
        matches: entry.matches ?? [],
        ...(entry.excludeMatches?.length ? { excludeMatches: entry.excludeMatches } : {}),
        ...(entry.allFrames !== undefined ? { allFrames: entry.allFrames } : {}),
        ...(entry.runAt ? { runAt: entry.runAt } : {}),
        ...(entry.world ? { world: entry.world } : {}),
        ...(entry.matchOriginAsFallback !== undefined ? { matchOriginAsFallback: entry.matchOriginAsFallback } : {}),
      };
    });
}

function toRel(outDir: string, absPath: string): string {
  return relative(outDir, absPath).replaceAll("\\", "/");
}

export function generateManifest(inputs: ManifestBuildInputs): Record<string, unknown> {
  const {
    config,
    backgroundFile,
    backgroundModule = true,
    htmlFiles,
    unlistedHtmlFiles = [],
    unlistedJsFiles = [],
    contentOutputs,
    icons,
    defaultLocale,
    hasWasm,
    isDev,
    dynamicContentScripts = false,
    devKey,
    dnrRuleResources = [],
    pkgMeta,
  } = inputs;
  const userManifest = config.manifest;
  // Ladybird reads Firefox-style manifests (background.scripts, browser_specific_settings, sidebar_action), so it is built like Firefox.
  const isFirefox = config.browser === "firefox" || config.browser === "firefox-android" || config.browser === "ladybird";
  const isAndroid = config.browser === "firefox-android";

  const manifest: Record<string, unknown> = {
    manifest_version: config.manifestVersion,
    name: userManifest.name ?? pkgMeta.name ?? "extkit-extension",
    version: userManifest.version ?? pkgMeta.version ?? "0.1.0",
    ...(pkgMeta.description ? { description: pkgMeta.description } : {}),
    ...(icons ? { icons } : {}),
    ...(isDev && devKey && !userManifest.key ? { key: devKey } : {}),
    ...(defaultLocale && !userManifest.default_locale ? { default_locale: defaultLocale } : {}),
  };

  if (backgroundFile) {
    if (config.manifestVersion === 2) {
      manifest.background = {
        scripts: [toRel(config.outDir, backgroundFile)],
        persistent: false,
      };
    } else if (isFirefox) {
      manifest.background = {
        scripts: [toRel(config.outDir, backgroundFile)],
        ...(backgroundModule ? { type: "module" } : {}),
      };
    } else {
      manifest.background = {
        service_worker: toRel(config.outDir, backgroundFile),
        ...(backgroundModule ? { type: "module" } : {}),
      };
    }
  }

  // A toolbar button without a popup: Plasmo always adds one, and a config can ask for one with `action: {}` (it needs no popup page).
  const declaredAction = typeof userManifest.action === "object" && userManifest.action !== null;
  if (htmlFiles.popup || declaredAction) {
    const popupPayload = {
      ...(htmlFiles.popup ? { default_popup: toRel(config.outDir, htmlFiles.popup) } : {}),
      ...(icons ? { default_icon: icons } : {}),
      ...(typeof userManifest.action === "object" && userManifest.action ? userManifest.action : {}),
    };
    if (config.manifestVersion === 2) {
      manifest.browser_action = popupPayload;
    } else {
      manifest.action = popupPayload;
    }
  }

  if (htmlFiles.options) {
    manifest.options_ui = {
      page: toRel(config.outDir, htmlFiles.options),
      open_in_tab: true,
    };
  }

  if (htmlFiles.sidepanel && !isAndroid) {
    if (isFirefox) {
      manifest.sidebar_action = {
        default_panel: toRel(config.outDir, htmlFiles.sidepanel),
        default_title: manifest.name,
      };
    } else {
      manifest.side_panel = {
        default_path: toRel(config.outDir, htmlFiles.sidepanel),
      };
      if (config.manifestVersion === 3) {
        const existingPerms = Array.isArray(manifest.permissions) ? (manifest.permissions as string[]) : [];
        const userPerms = Array.isArray(userManifest.permissions) ? (userManifest.permissions as string[]) : [];
        manifest.permissions = [...new Set([...userPerms, ...existingPerms, "sidePanel"])];
      }
    }
  }

  if (isFirefox) {
    // Fill in what is missing and keep what the project set: a manifest that only adds `data_collection_permissions`
    // still gets an id and a minimum version.
    const userSettings = (userManifest.browser_specific_settings ?? {}) as Record<string, unknown>;
    const userGecko = (userSettings.gecko ?? {}) as Record<string, unknown>;
    const userAndroid = (userSettings.gecko_android ?? {}) as Record<string, unknown>;
    manifest.browser_specific_settings = {
      ...userSettings,
      gecko: {
        id: `${defaultGeckoSlug(String(manifest.name), config.rootDir)}@extkit.local`,
        strict_min_version: "128.0",
        ...userGecko,
      },
      ...(isAndroid || userSettings.gecko_android
        ? { gecko_android: { strict_min_version: "128.0", ...userAndroid } }
        : {}),
    };
  }

  if (htmlFiles.newtab) {
    manifest.chrome_url_overrides = {
      newtab: toRel(config.outDir, htmlFiles.newtab),
    };
  }

  if (htmlFiles.devtools) {
    manifest.devtools_page = toRel(config.outDir, htmlFiles.devtools);
  }

  if (htmlFiles.sandbox) {
    manifest.sandbox = {
      pages: [toRel(config.outDir, htmlFiles.sandbox)],
    };
  }

  if (htmlFiles.offscreen && config.manifestVersion === 3) {
    const existingPerms = Array.isArray(manifest.permissions) ? (manifest.permissions as string[]) : [];
    const userPerms = Array.isArray(userManifest.permissions) ? (userManifest.permissions as string[]) : [];
    const combined = new Set([...userPerms, ...existingPerms, "offscreen"]);
    manifest.permissions = [...combined];
  }

  const manifestContentScripts = contentOutputs.filter(
    ({ entry }) => entry.registration !== "runtime",
  );
  if (manifestContentScripts.length > 0 && !dynamicContentScripts) {
    manifest.content_scripts = manifestContentScripts.map(({ entry, js, css }) => {
      if (!entry.matches || entry.matches.length === 0) {
        throw new Error(
          `Content script "${entry.inputPath}" is missing \`matches\`; specify explicit URL patterns instead of falling back to <all_urls>.`,
        );
      }
      const includeManifestCss =
        entry.cssInjectionMode !== "ui" && entry.cssInjectionMode !== "manual" && css.length > 0;
      return {
        matches: entry.matches,
        ...(entry.excludeMatches?.length ? { exclude_matches: entry.excludeMatches } : {}),
        ...(entry.includeGlobs?.length ? { include_globs: entry.includeGlobs } : {}),
        ...(entry.matchAboutBlank !== undefined ? { match_about_blank: entry.matchAboutBlank } : {}),
        ...(entry.matchOriginAsFallback !== undefined && config.manifestVersion !== 2
          ? { match_origin_as_fallback: entry.matchOriginAsFallback }
          : {}),
        js: js.map((f) => toRel(config.outDir, f)),
        ...(includeManifestCss ? { css: css.map((f) => toRel(config.outDir, f)) } : {}),
        ...(entry.runAt ? { run_at: entry.runAt } : {}),
        ...(entry.allFrames !== undefined ? { all_frames: entry.allFrames } : {}),
        ...(entry.world && config.manifestVersion !== 2 ? { world: entry.world } : {}),
      };
    });
  }

function toWarMatchPattern(pattern: string): string {
  if (pattern === "<all_urls>") return pattern;
  const m = pattern.match(/^([^:]+:\/\/[^/]+)(?:\/.*)?$/);
  return m ? `${m[1]}/*` : pattern;
}

  // Auto-generate web_accessible_resources from content-script assets & unlisted scripts
  if (config.manifestVersion === 2) {
    const mv2Resources = new Set<string>();
    for (const { assets } of contentOutputs) {
      for (const f of assets) mv2Resources.add(toRel(config.outDir, f));
    }
    for (const f of unlistedHtmlFiles) mv2Resources.add(toRel(config.outDir, f));
    for (const f of unlistedJsFiles) mv2Resources.add(toRel(config.outDir, f));
    if (mv2Resources.size > 0) {
      manifest.web_accessible_resources = [...mv2Resources];
    }
  } else {
    const warEntries: Array<{ resources: string[]; matches: string[] }> = [];
    for (const { entry, assets } of contentOutputs) {
      if (assets.length > 0) {
        warEntries.push({
          resources: assets.map((f) => toRel(config.outDir, f)),
          matches: [...new Set((entry.matches ?? ["<all_urls>"]).map(toWarMatchPattern))],
        });
      }
    }
    const hasUserWar = Array.isArray(userManifest.web_accessible_resources);
    const declaredWarResources = new Set<string>();
    if (hasUserWar) {
      for (const item of userManifest.web_accessible_resources as Array<{ resources?: string[] }>) {
        if (item && Array.isArray(item.resources)) {
          for (const r of item.resources) declaredWarResources.add(r);
        }
      }
    }
    const autoUnlisted = hasUserWar
      ? []
      : unlistedJsFiles
          .map((f) => toRel(config.outDir, f))
          .filter((rel) => !declaredWarResources.has(rel));
    if (autoUnlisted.length > 0) {
      const matches = config.unlistedMatches?.length
        ? [...new Set(config.unlistedMatches.map(toWarMatchPattern))]
        : ["<all_urls>"];
      if (!config.unlistedMatches?.length && !config.suppressWarnings) {
        console.warn(
          `[extkit] Unlisted script(s) ${autoUnlisted.join(", ")} are web-accessible to every website (<all_urls>). ` +
            `Set \`unlistedMatches\` in your config to the sites that call injectScript(), or declare ` +
            `\`manifest.web_accessible_resources\` yourself.`,
        );
      }
      warEntries.push({
        resources: autoUnlisted,
        matches,
      });
    }
    if (warEntries.length > 0) {
      manifest.web_accessible_resources = warEntries;
    }
  }

  if (isDev && config.manifestVersion === 3 && contentOutputs.length > 0) {
    const existingPerms = Array.isArray(manifest.permissions) ? (manifest.permissions as string[]) : [];
    const userPerms = Array.isArray(userManifest.permissions) ? (userManifest.permissions as string[]) : [];
    manifest.permissions = [...new Set([...userPerms, ...existingPerms, "scripting"])];

    // Reloading a content script means finding its tabs by URL and injecting into them, and Chrome only allows both
    // on sites the extension has access to. A content script match alone does not grant that, so a dev build adds the
    // same sites as host permissions. Production builds are not changed.
    const scripts = dynamicContentScripts
      ? manifestContentScripts.map(({ entry }) => ({ matches: entry.matches }))
      : Array.isArray(manifest.content_scripts)
        ? (manifest.content_scripts as Array<{ matches?: string[] }>)
        : [];
    const hostsNow = Array.isArray(manifest.host_permissions) ? (manifest.host_permissions as string[]) : [];
    const hosts = new Set([...hostsNow, ...scripts.flatMap((c) => c.matches ?? [])]);
    if (hosts.size > 0) manifest.host_permissions = [...hosts];
  }

  if (dnrRuleResources.length > 0 && config.manifestVersion !== 2) {
    manifest.declarative_net_request = {
      rule_resources: dnrRuleResources,
    };
    const existingPerms = Array.isArray(manifest.permissions) ? (manifest.permissions as string[]) : [];
    const userPerms = Array.isArray(userManifest.permissions) ? (userManifest.permissions as string[]) : [];
    const hasDnrPerm =
      userPerms.includes("declarativeNetRequest") ||
      userPerms.includes("declarativeNetRequestWithHostAccess") ||
      existingPerms.includes("declarativeNetRequest") ||
      existingPerms.includes("declarativeNetRequestWithHostAccess");
    if (!hasDnrPerm) {
      manifest.permissions = [...new Set([...userPerms, ...existingPerms, "declarativeNetRequest"])];
    }
  }

  if (hasWasm) {
    if (config.manifestVersion === 2) {
      const base =
        typeof userManifest.content_security_policy === "string"
          ? userManifest.content_security_policy
          : "script-src 'self'; object-src 'self'";
      manifest.content_security_policy = new ContentSecurityPolicy(base)
        .add("script-src", "'wasm-unsafe-eval'")
        .toString();
    } else {
      const userObj =
        typeof userManifest.content_security_policy === "object" && userManifest.content_security_policy
          ? (userManifest.content_security_policy as Record<string, unknown>)
          : {};
      const base =
        typeof userObj.extension_pages === "string"
          ? userObj.extension_pages
          : "script-src 'self'; object-src 'self'";
      manifest.content_security_policy = {
        ...userObj,
        extension_pages: new ContentSecurityPolicy(base).add("script-src", "'wasm-unsafe-eval'").toString(),
      };
    }
  }

  if (isDev && isFirefox && config.manifestVersion === 3) {
    // Firefox's default Manifest V3 policy includes upgrade-insecure-requests, which turns the dev server's ws:// into
    // wss:// (the handshake fails with close code 1015), so the background page never connects and a save reloads
    // nothing. A dev build says what Firefox's default says without that one directive. Production builds are not changed.
    const current =
      typeof manifest.content_security_policy === "object" && manifest.content_security_policy
        ? (manifest.content_security_policy as Record<string, unknown>)
        : typeof userManifest.content_security_policy === "object" && userManifest.content_security_policy
          ? (userManifest.content_security_policy as Record<string, unknown>)
          : {};
    const pages = typeof current.extension_pages === "string" ? current.extension_pages : "script-src 'self'; object-src 'self'";
    manifest.content_security_policy = {
      ...current,
      extension_pages: pages.replace(/;?\s*upgrade-insecure-requests\s*;?/gi, ";").replace(/^\s*;\s*/, "").replace(/;\s*;/g, ";").trim(),
    };
  }

  if (htmlFiles.sandbox && config.manifestVersion !== 2) {
    const existingCsp =
      typeof manifest.content_security_policy === "object" && manifest.content_security_policy
        ? (manifest.content_security_policy as Record<string, unknown>)
        : {};
    if (!existingCsp.sandbox) {
      manifest.content_security_policy = {
        ...existingCsp,
        sandbox:
          "sandbox allow-scripts allow-forms allow-popups allow-modals; script-src 'self' 'unsafe-inline' 'unsafe-eval'; child-src 'self';",
      };
    }
  }

  if (config.crossOriginIsolated) {
    manifest.cross_origin_opener_policy ??= { value: "same-origin" };
    manifest.cross_origin_embedder_policy ??= { value: "require-corp" };
  }

  const merged: Record<string, unknown> = {
    ...manifest,
    ...userManifest,
    ...(manifest.content_security_policy !== undefined
      ? { content_security_policy: manifest.content_security_policy }
      : {}),
    ...(Array.isArray(manifest.permissions) && Array.isArray(userManifest.permissions)
      ? { permissions: [...new Set([...(userManifest.permissions as string[]), ...(manifest.permissions as string[])])] }
      : {}),
    ...(Array.isArray(manifest.web_accessible_resources) && Array.isArray(userManifest.web_accessible_resources)
      ? {
          web_accessible_resources: [
            ...new Map(
              [
                ...(userManifest.web_accessible_resources as unknown[]),
                ...(manifest.web_accessible_resources as unknown[]),
              ].map((entry) => [JSON.stringify(entry), entry]),
            ).values(),
          ],
        }
      : {}),
    ...(manifest.background && userManifest.background
      ? { background: { ...(manifest.background as object), ...(userManifest.background as object) } }
      : {}),
    ...(manifest.action && userManifest.action
      ? { action: { ...(manifest.action as object), ...(userManifest.action as object) } }
      : {}),
    // Manifest V2: the generated popup stays when the project sets other browser_action keys (title, icons).
    ...(manifest.browser_action && userManifest.browser_action
      ? { browser_action: { ...(manifest.browser_action as object), ...(userManifest.browser_action as object) } }
      : {}),
    // Already merged with the project's own settings above; the plain spread of the user manifest would drop the defaults.
    ...(manifest.browser_specific_settings ? { browser_specific_settings: manifest.browser_specific_settings } : {}),
  };

  if ((isFirefox || merged.manifest_version === 2) && Array.isArray(merged.web_accessible_resources)) {
    merged.web_accessible_resources = (merged.web_accessible_resources as Array<unknown>).map((entry) => {
      if (entry && typeof entry === "object" && "use_dynamic_url" in entry) {
        const { use_dynamic_url: _omit, ...rest } = entry as Record<string, unknown>;
        return rest;
      }
      return entry;
    });
  }

  if (isAndroid) {
    delete merged.sidebar_action;
    delete merged.side_panel;
    delete merged.commands;
    delete merged.omnibox;
  }

  if (config.vendorVersion) {
    if (isFirefox) {
      const bss =
        typeof merged.browser_specific_settings === "object" && merged.browser_specific_settings
          ? { ...(merged.browser_specific_settings as Record<string, unknown>) }
          : {};
      const gecko =
        typeof bss.gecko === "object" && bss.gecko ? { ...(bss.gecko as Record<string, unknown>) } : {};
      if (!gecko.strict_min_version) {
        gecko.strict_min_version = /^\d+$/.test(config.vendorVersion)
          ? `${config.vendorVersion}.0`
          : config.vendorVersion;
      }
      bss.gecko = gecko;
      merged.browser_specific_settings = bss;
    } else if (config.browser !== "safari" && !merged.minimum_chrome_version) {
      merged.minimum_chrome_version = config.vendorVersion;
    }
  }

  return resolveVendorManifestKeys(merged, config.browser);
}

/**
 * Computes human-readable provenance explanations for each declared permission
 * (config field, generated entrypoint, ruleset, dev HMR, or manifest hook).
 */
export function explainManifestPermissions(
  finalManifest: Record<string, unknown>,
  ctx: {
    configPermissions?: string[];
    hasSidepanel?: boolean;
    hasOffscreen?: boolean;
    hasDnr?: boolean;
    isDevContent?: boolean;
  } = {},
): Record<string, string[]> {
  const perms = Array.isArray(finalManifest.permissions)
    ? (finalManifest.permissions as unknown[]).filter((p): p is string => typeof p === "string")
    : [];
  const cfgSet = new Set(ctx.configPermissions ?? []);
  const out: Record<string, string[]> = {};
  for (const p of perms) {
    const reasons: string[] = [];
    if (cfgSet.has(p)) reasons.push("extkit.config.* manifest.permissions");
    if (p === "sidePanel" && (ctx.hasSidepanel || finalManifest.side_panel)) {
      reasons.push("generated from sidepanel entrypoint");
    }
    if (p === "offscreen" && ctx.hasOffscreen) {
      reasons.push("generated from offscreen entrypoint");
    }
    if (p === "declarativeNetRequest" && (ctx.hasDnr || finalManifest.declarative_net_request)) {
      reasons.push("generated from *.dnr.ts ruleset");
    }
    if (p === "scripting" && ctx.isDevContent) {
      reasons.push("generated for dev content-script HMR");
    }
    if (reasons.length === 0) {
      reasons.push("build:manifestGenerated hook or plugin");
    }
    out[p] = reasons;
  }
  return out;
}

export async function readPackageMeta(rootDir: string) {
  const file = Bun.file(join(rootDir, "package.json"));
  if (!(await file.exists())) return {};
  try {
    const pkg = (await file.json()) as { name?: string | undefined; version?: string; description?: string | undefined };
    return {
      name: pkg.name,
      version: manifestVersionFrom(pkg.version),
      description: pkg.description,
    };
  } catch {
    return {};
  }
}

/**
 * The part of the default Firefox add-on id before `@extkit.local`. A localized name (`__MSG_appName__`) or one with
 * no Latin letters would give an empty or meaningless id, shared by every such extension, so the project folder's
 * name is used then, and `extension` as a last resort.
 */
export function defaultGeckoSlug(name: string, rootDir: string): string {
  const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const fromName = name.startsWith("__MSG_") ? "" : slugOf(name);
  return fromName || slugOf(basename(rootDir)) || "extension";
}

/**
 * A browser version is one to four numbers, each 0 to 65535. `v1.2.3` and `1.0.0-canary.3` give `1.2.3` and `1.0.0`;
 * a version with no leading number, or one past the limit, gives `0.1.0` rather than a manifest the store rejects.
 */
export function manifestVersionFrom(raw: unknown): string {
  if (typeof raw !== "string") return "0.1.0";
  const m = /^v?(\d+(?:\.\d+){0,3})/.exec(raw.trim());
  if (!m) return "0.1.0";
  const parts = m[1]!.split(".");
  return parts.every((p) => Number(p) <= 65535) ? parts.join(".") : "0.1.0";
}
