import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { auditExtension } from "./audit";
import { createAnsi, type AnsiPalette } from "./cli-ui";
import { installOnDevice, type DeviceInstallResult } from "./devices";
import type { BrowserTarget, ManifestEnv, ManifestVersion } from "./types";

export type CapabilityStatus =
  | "supported"
  | "partial"
  | "unsupported"
  | "unknown"
  | "vendor-restricted";

export type SupportTier = 1 | 2 | 3 | 4;

export type AdapterPlatform =
  | "windows"
  | "macos"
  | "linux"
  | "android"
  | "ios"
  | "ipados"
  | "harmonyos";

export type AdapterEngine = "chromium" | "gecko" | "webkit" | "arkweb" | "custom";

export interface AdapterCapabilities {
  build: CapabilityStatus;
  runtime: CapabilityStatus;
  devAndDebug: CapabilityStatus;
  deviceInstall: CapabilityStatus;
  packaging: CapabilityStatus;
  signing: CapabilityStatus;
  publishing: CapabilityStatus;
}

export interface AdapterCompatFinding {
  level: "warn" | "error" | "info";
  code: string;
  message: string;
}

export interface BrowserAdapter {
  id: string;
  name: string;
  engine: AdapterEngine;
  platforms: AdapterPlatform[];
  tier: SupportTier;
  manifestVersions: ManifestVersion[];
  packageFormats: string[];
  capabilities: AdapterCapabilities;
  notes?: string;
  docsUrl?: string;
  transformManifest?: (
    manifest: Record<string, unknown>,
    env: ManifestEnv,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  checkCompatibility?: (
    manifest: Record<string, unknown>,
    detectedApis: string[],
  ) => AdapterCompatFinding[];
  installOnDevice?: (ctx: {
    outDir: string;
    deviceId?: string;
    devPort?: number;
    dryRun?: boolean;
  }) => Promise<DeviceInstallResult>;
}

export function defineBrowserAdapter(adapter: BrowserAdapter): BrowserAdapter {
  return adapter;
}

export const BUILTIN_BROWSER_ADAPTERS: BrowserAdapter[] = [
  defineBrowserAdapter({
    id: "chrome",
    name: "Google Chrome",
    engine: "chromium",
    platforms: ["windows", "macos", "linux"],
    tier: 1,
    manifestVersions: [3, 2],
    packageFormats: ["zip", "crx"],
    capabilities: {
      build: "supported",
      runtime: "supported",
      devAndDebug: "supported",
      deviceInstall: "supported",
      packaging: "supported",
      signing: "supported",
      publishing: "supported",
    },
    docsUrl: "https://developer.chrome.com/docs/extensions/",
  }),
  defineBrowserAdapter({
    id: "edge",
    name: "Microsoft Edge",
    engine: "chromium",
    platforms: ["windows", "macos", "linux"],
    tier: 1,
    manifestVersions: [3, 2],
    packageFormats: ["zip", "crx"],
    capabilities: {
      build: "supported",
      runtime: "supported",
      devAndDebug: "supported",
      deviceInstall: "supported",
      packaging: "supported",
      signing: "supported",
      publishing: "supported",
    },
    docsUrl: "https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/",
  }),
  defineBrowserAdapter({
    id: "firefox",
    name: "Mozilla Firefox",
    engine: "gecko",
    platforms: ["windows", "macos", "linux"],
    tier: 1,
    manifestVersions: [3, 2],
    packageFormats: ["xpi", "zip"],
    capabilities: {
      build: "supported",
      runtime: "supported",
      devAndDebug: "supported",
      deviceInstall: "supported",
      packaging: "supported",
      signing: "supported",
      publishing: "supported",
    },
    docsUrl: "https://extensionworkshop.com/",
  }),
  defineBrowserAdapter({
    id: "firefox-android",
    name: "Firefox for Android",
    engine: "gecko",
    platforms: ["android"],
    tier: 2,
    manifestVersions: [3, 2],
    packageFormats: ["xpi", "zip"],
    capabilities: {
      build: "supported",
      runtime: "supported",
      devAndDebug: "partial",
      deviceInstall: "partial",
      packaging: "supported",
      signing: "supported",
      publishing: "supported",
    },
    notes: "AMO supports Android compatibility; device testing uses ADB / web-ext.",
    docsUrl: "https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/",
    installOnDevice: (ctx) => installOnDevice({ target: "firefox-android", ...ctx }),
  }),
  defineBrowserAdapter({
    id: "safari",
    name: "Apple Safari (macOS / iOS / iPadOS)",
    engine: "webkit",
    platforms: ["macos", "ios", "ipados"],
    tier: 2,
    manifestVersions: [3, 2],
    packageFormats: ["xcodeproj", "app", "ipa"],
    capabilities: {
      build: "supported",
      runtime: "supported",
      devAndDebug: "partial",
      deviceInstall: "partial",
      packaging: "supported",
      signing: "partial",
      publishing: "partial",
    },
    notes: "macOS Xcode + xcrun safari-web-extension-converter required for app wrapper & signing.",
    docsUrl: "https://developer.apple.com/documentation/safariservices/safari-web-extensions",
    installOnDevice: (ctx) => installOnDevice({ target: "safari", ...ctx }),
  }),
  defineBrowserAdapter({
    id: "opera",
    name: "Opera Desktop",
    engine: "chromium",
    platforms: ["windows", "macos", "linux"],
    tier: 2,
    manifestVersions: [3, 2],
    packageFormats: ["zip", "crx"],
    capabilities: {
      build: "supported",
      runtime: "supported",
      devAndDebug: "supported",
      deviceInstall: "supported",
      packaging: "supported",
      signing: "supported",
      publishing: "partial",
    },
  }),
  defineBrowserAdapter({
    id: "huawei-desktop",
    name: "Huawei Browser (HarmonyOS PC / 2-in-1)",
    engine: "arkweb",
    platforms: ["harmonyos", "windows"],
    tier: 2,
    manifestVersions: [3, 2],
    packageFormats: ["crx", "zip"],
    capabilities: {
      build: "supported",
      runtime: "partial",
      devAndDebug: "partial",
      deviceInstall: "partial",
      packaging: "supported",
      signing: "unknown",
      publishing: "vendor-restricted",
    },
    notes:
      "Desktop Huawei Browser supports unpacked/CRX developer mode; HarmonyOS native messaging uses WebNativeMessagingExtensionAbility.",
    docsUrl: "https://developer.huawei.com/consumer/en/doc/HarmonyOS-Guides/web-native-messaging/",
    installOnDevice: (ctx) => installOnDevice({ target: "huawei-desktop", ...ctx }),
  }),
  defineBrowserAdapter({
    id: "samsung-android",
    name: "Samsung Internet (Android SIX)",
    engine: "chromium",
    platforms: ["android"],
    tier: 3,
    manifestVersions: [3, 2],
    packageFormats: ["apk", "crx"],
    capabilities: {
      build: "partial",
      runtime: "vendor-restricted",
      devAndDebug: "vendor-restricted",
      deviceInstall: "vendor-restricted",
      packaging: "vendor-restricted",
      signing: "vendor-restricted",
      publishing: "vendor-restricted",
    },
    notes: "Requires Samsung Internet Extension (SIX) partner SDK / Galaxy Store approval.",
    docsUrl: "https://developer.samsung.com/browser/android/extension-guide.html",
  }),
  defineBrowserAdapter({
    id: "huawei-mobile",
    name: "Huawei Browser (HarmonyOS Mobile)",
    engine: "arkweb",
    platforms: ["harmonyos"],
    tier: 3,
    manifestVersions: [3],
    packageFormats: ["unknown"],
    capabilities: {
      build: "partial",
      runtime: "unknown",
      devAndDebug: "unknown",
      deviceInstall: "vendor-restricted",
      packaging: "unknown",
      signing: "vendor-restricted",
      publishing: "vendor-restricted",
    },
    notes: "HarmonyOS 6.1+ / Browser 6.1.4+ has a curated mobile extension catalog; 3rd-party SDK is unverified.",
  }),
  defineBrowserAdapter({
    id: "uc-harmonyos",
    name: "UC Browser (Mobile / HarmonyOS NEXT)",
    engine: "custom",
    platforms: ["harmonyos", "android", "ios"],
    tier: 4,
    manifestVersions: [],
    packageFormats: [],
    capabilities: {
      build: "unsupported",
      runtime: "unsupported",
      devAndDebug: "unsupported",
      deviceInstall: "unsupported",
      packaging: "unsupported",
      signing: "unsupported",
      publishing: "unsupported",
    },
    notes: "Research-only: mobile UC Browser on Android/iOS/HarmonyOS NEXT does not support 3rd-party WebExtensions.",
  }),
  defineBrowserAdapter({
    id: "qq-harmonyos",
    name: "QQ Browser (Mobile / HarmonyOS NEXT)",
    engine: "custom",
    platforms: ["harmonyos", "android", "ios"],
    tier: 4,
    manifestVersions: [],
    packageFormats: [],
    capabilities: {
      build: "unsupported",
      runtime: "unsupported",
      devAndDebug: "unsupported",
      deviceInstall: "unsupported",
      packaging: "unsupported",
      signing: "unsupported",
      publishing: "unsupported",
    },
    notes: "Research-only: mobile QQ Browser on Android/iOS/HarmonyOS NEXT does not support 3rd-party WebExtensions.",
  }),
];

export class BrowserAdapterRegistry {
  private readonly adapters = new Map<string, BrowserAdapter>();

  constructor(initial: BrowserAdapter[] = BUILTIN_BROWSER_ADAPTERS) {
    for (const adapter of initial) {
      this.register(adapter);
    }
  }

  register(adapter: BrowserAdapter): this {
    this.adapters.set(adapter.id, adapter);
    return this;
  }

  get(id: string): BrowserAdapter | undefined {
    return this.adapters.get(id);
  }

  list(filter?: { tier?: SupportTier; target?: string }): BrowserAdapter[] {
    let items = [...this.adapters.values()];
    if (filter?.tier !== undefined) {
      items = items.filter((a) => a.tier === filter.tier);
    }
    if (filter?.target) {
      const q = filter.target.toLowerCase();
      items = items.filter((a) => a.id.toLowerCase() === q || a.name.toLowerCase().includes(q));
    }
    return items;
  }
}

export const defaultAdapterRegistry = new BrowserAdapterRegistry();

export interface CompatibilityMatrixReport {
  count: number;
  adapters: BrowserAdapter[];
}

export function getCompatibilityMatrix(
  options: { target?: string; tier?: SupportTier; registry?: BrowserAdapterRegistry } = {},
): CompatibilityMatrixReport {
  const reg = options.registry ?? defaultAdapterRegistry;
  const adapters = reg.list({ target: options.target, tier: options.tier });
  return { count: adapters.length, adapters };
}

function colorCap(status: CapabilityStatus, c: AnsiPalette): string {
  switch (status) {
    case "supported":
      return c.green("ok");
    case "partial":
      return c.yellow("part");
    case "vendor-restricted":
      return c.yellow("gated");
    case "unknown":
      return c.dim("?");
    case "unsupported":
      return c.red("no");
  }
}

export function formatCompatMatrix(
  report: CompatibilityMatrixReport,
  c: AnsiPalette = createAnsi(),
): string {
  const lines = [
    `${c.bold("ExtKit Browser Compatibility Matrix")} ${c.dim(`(${report.count} targets)`)}`,
    c.dim("  Target             Tier  Platforms               Build | Run | Dev | DevInst | Pack | Sign | Pub"),
  ];
  for (const a of report.adapters) {
    const tierBadge =
      a.tier === 1
        ? c.green(`T${a.tier}`)
        : a.tier === 2
          ? c.cyan(`T${a.tier}`)
          : a.tier === 3
            ? c.yellow(`T${a.tier}`)
            : c.red(`T${a.tier}`);
    const plats = a.platforms.join(",").slice(0, 22).padEnd(22);
    const caps = a.capabilities;
    const row = [
      colorCap(caps.build, c),
      colorCap(caps.runtime, c),
      colorCap(caps.devAndDebug, c),
      colorCap(caps.deviceInstall, c),
      colorCap(caps.packaging, c),
      colorCap(caps.signing, c),
      colorCap(caps.publishing, c),
    ].join(" | ");
    lines.push(`  ${c.bold(a.id.padEnd(18))} ${tierBadge}    ${c.dim(plats)}  ${row}`);
    if (a.notes) {
      lines.push(`    ${c.dim(a.notes)}`);
    }
  }
  return lines.join("\n");
}

export interface CompatCheckReport {
  target: string;
  tier: SupportTier;
  compatible: boolean;
  detectedApis: string[];
  declaredPermissions: string[];
  findings: AdapterCompatFinding[];
}

const API_TARGET_NOTES: Record<string, Record<string, { level: "warn" | "error"; message: string }>> = {
  sidePanel: {
    firefox: { level: "warn", message: "chrome.sidePanel is Chromium-only; use browser.sidebarAction on Firefox." },
    "firefox-android": { level: "error", message: "sidePanel / sidebarAction is not supported on Firefox for Android." },
    safari: { level: "warn", message: "chrome.sidePanel is not supported in Safari Web Extensions." },
  },
  offscreen: {
    firefox: { level: "error", message: "chrome.offscreen is Chromium-only and unavailable in Firefox." },
    "firefox-android": { level: "error", message: "chrome.offscreen is unavailable in Firefox for Android." },
    safari: { level: "error", message: "chrome.offscreen is unavailable in Safari." },
  },
  userScripts: {
    safari: { level: "warn", message: "chrome.userScripts has limited/version-gated support in Safari." },
    "huawei-mobile": { level: "warn", message: "userScripts support on HarmonyOS mobile browser is unverified." },
  },
  nativeMessaging: {
    "firefox-android": { level: "error", message: "nativeMessaging is not supported on Firefox for Android." },
    "huawei-desktop": {
      level: "warn",
      message: "HarmonyOS PC native messaging requires WebNativeMessagingExtensionAbility + dataShare host.",
    },
  },
};

export async function checkAdapterCompatibility(
  rootDir = process.cwd(),
  options: {
    target?: string;
    browser?: BrowserTarget;
    manifestVersion?: ManifestVersion;
    registry?: BrowserAdapterRegistry;
  } = {},
): Promise<CompatCheckReport> {
  const reg = options.registry ?? defaultAdapterRegistry;
  const targetId = options.target ?? options.browser ?? "chrome";
  const adapter = reg.get(targetId);
  const auditBrowser: BrowserTarget =
    options.browser ??
    (targetId === "firefox" || targetId === "firefox-android" || targetId === "safari" || targetId === "edge" || targetId === "opera"
      ? targetId
      : "chrome");

  const audit = await auditExtension(rootDir, {
    browser: auditBrowser,
    manifestVersion: options.manifestVersion,
  });

  const findings: AdapterCompatFinding[] = [];
  if (!adapter) {
    findings.push({
      level: "error",
      code: "UNKNOWN_TARGET",
      message: `Unknown browser adapter target "${targetId}".`,
    });
    return {
      target: targetId,
      tier: 4,
      compatible: false,
      detectedApis: audit.detectedApis,
      declaredPermissions: audit.declaredPermissions,
      findings,
    };
  }

  if (adapter.tier === 4 || adapter.capabilities.build === "unsupported") {
    findings.push({
      level: "error",
      code: "UNSUPPORTED_TARGET",
      message: `${adapter.name} (Tier ${adapter.tier}) does not support third-party WebExtensions.`,
    });
  } else if (adapter.tier === 3) {
    findings.push({
      level: "warn",
      code: "VENDOR_RESTRICTED_TARGET",
      message: `${adapter.name} (Tier 3) is vendor-restricted / partner-gated.`,
    });
  }

  const allApis = new Set([...audit.detectedApis, ...audit.declaredPermissions]);
  for (const api of allApis) {
    const note = API_TARGET_NOTES[api]?.[adapter.id];
    if (note) {
      findings.push({
        level: note.level,
        code: `API_${api.toUpperCase()}_${adapter.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`,
        message: note.message,
      });
    }
  }

  if (adapter.checkCompatibility) {
    const pkgManifestPath = join(resolve(rootDir), "manifest.json");
    let manifestObj: Record<string, unknown> = {};
    if (existsSync(pkgManifestPath)) {
      try {
        manifestObj = JSON.parse(await Bun.file(pkgManifestPath).text()) as Record<string, unknown>;
      } catch {}
    }
    findings.push(...adapter.checkCompatibility(manifestObj, audit.detectedApis));
  }

  return {
    target: adapter.id,
    tier: adapter.tier,
    compatible: !findings.some((f) => f.level === "error"),
    detectedApis: audit.detectedApis,
    declaredPermissions: audit.declaredPermissions,
    findings,
  };
}

export function formatCompatCheckReport(
  report: CompatCheckReport,
  c: AnsiPalette = createAnsi(),
): string {
  const badge = report.compatible ? c.green("COMPATIBLE") : c.red("INCOMPATIBLE");
  const lines = [
    `${c.bold("ExtKit Compat Check")} ${badge} ${c.dim(`(target=${report.target}, T${report.tier})`)}`,
    `  ${c.dim("Detected APIs:")} ${report.detectedApis.join(", ") || "(none)"}`,
  ];
  if (report.findings.length === 0) {
    lines.push(`  ${c.green("✔")} No target compatibility warnings or errors.`);
  } else {
    for (const f of report.findings) {
      const icon = f.level === "error" ? c.red("✖") : f.level === "warn" ? c.yellow("!") : c.cyan("i");
      lines.push(`  ${icon} [${f.code}] ${f.message}`);
    }
  }
  return lines.join("\n");
}
