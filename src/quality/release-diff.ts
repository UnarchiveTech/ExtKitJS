// What changes for users when this build replaces the last published one: permissions and hosts added or removed,
// the install warnings Chrome will show because of that, and other manifest changes a reviewer will notice.
// Pure functions over two manifests; `auditExtension({ prevManifestPath })` and `extkit build` call them.

import { own } from "../util/own";

type Manifest = Record<string, unknown>;

export interface ReleaseDiff {
  previousVersion?: string;
  version?: string | undefined;
  permissions: { added: string[]; removed: string[] };
  optionalPermissions: { added: string[]; removed: string[] };
  /** Hosts from `host_permissions`, MV2 `permissions`, and content script `matches`. */
  hosts: { added: string[]; removed: string[] };
  /** The install warnings users will see now that they did not see before, and the ones that go away. */
  warnings: { added: string[]; removed: string[] };
  /** Other manifest changes worth a look: CSP, background, externally_connectable, web_accessible_resources. */
  other: string[];
  /** Chrome turns the extension off for existing users until they accept: a warning was added. */
  needsReapproval: boolean;
  /** The version in the manifest is not higher than the published one; the store refuses the upload. */
  versionNotIncreased: boolean;
  /** Nothing differs in permissions, hosts, warnings or the other fields above. */
  unchanged: boolean;
}

/** Permissions that show a line in Chrome's install prompt, by themselves. */
const PERMISSION_WARNING: Record<string, string> = {
  tabs: "Read your browsing history",
  history: "Read and change your browsing history on all your signed-in devices",
  bookmarks: "Read and change your bookmarks",
  topSites: "Read a list of your most frequently visited websites",
  notifications: "Display notifications",
  downloads: "Manage your downloads",
  management: "Manage your apps, extensions, and themes",
  nativeMessaging: "Communicate with cooperating native applications",
  clipboardRead: "Read data you copy and paste",
  clipboardWrite: "Modify data you copy and paste",
  geolocation: "Detect your physical location",
  privacy: "Change your privacy-related settings",
  debugger: "Access the page debugger backend for the browser",
  desktopCapture: "Capture content of your screen",
};

/** Permissions known to show nothing by themselves. Any other name is reported as "may show a warning". */
const NO_WARNING = new Set([
  "storage", "alarms", "activeTab", "contextMenus", "idle", "scripting", "sidePanel", "offscreen", "unlimitedStorage",
  "cookies", "webRequest", "webRequestBlocking", "declarativeNetRequestWithHostAccess", "identity", "tts", "power",
  "search", "sessions", "fontSettings", "gcm", "system.cpu", "system.memory", "system.storage", "userScripts",
]);

const ALL_SITES = new Set(["<all_urls>", "*://*/*", "http://*/*", "https://*/*", "*://*/", "http://*/", "https://*/"]);
const ALL_SITES_WARNING = "Read and change all your data on all websites";

const isHostPattern = (p: string): boolean => p === "<all_urls>" || /^(\*|https?|wss?|ftp|file):\/\//.test(p);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function hostsOf(m: Manifest): string[] {
  const fromContent = Array.isArray(m.content_scripts)
    ? (m.content_scripts as Array<{ matches?: unknown | undefined }>).flatMap((c) => strings(c?.matches))
    : [];
  return [...new Set([...strings(m.host_permissions), ...strings(m.permissions).filter(isHostPattern), ...fromContent])].sort();
}

function plainPermissions(m: Manifest): string[] {
  return [...new Set(strings(m.permissions).filter((p) => !isHostPattern(p)))].sort();
}

/** The host a match pattern is for, as a person reads it: `*://*.example.com/*` becomes `example.com` sites. */
function hostName(pattern: string): string {
  const m = /^(?:\*|https?|wss?|ftp|file):\/\/([^/]*)/.exec(pattern);
  const host = m?.[1] ?? pattern;
  return host.startsWith("*.") ? host.slice(2) : host;
}

/** The install prompt lines a manifest produces (declared, not optional, permissions only). */
export function installWarnings(m: Manifest): string[] {
  const out = new Set<string>();
  for (const p of plainPermissions(m)) {
    const known = own(PERMISSION_WARNING, p);
    if (known) out.add(known);
    else if (!NO_WARNING.has(p) && !p.startsWith("system.")) out.add(`May show a warning for "${p}"`);
  }
  const hosts = hostsOf(m);
  const specific = new Set<string>();
  for (const h of hosts) {
    if (ALL_SITES.has(h)) out.add(ALL_SITES_WARNING);
    else specific.add(hostName(h));
  }
  if (!out.has(ALL_SITES_WARNING)) for (const h of specific) out.add(`Read and change your data on ${h}`);
  return [...out].sort();
}

const diffSets = (prev: string[], curr: string[]) => ({
  added: curr.filter((x) => !prev.includes(x)),
  removed: prev.filter((x) => !curr.includes(x)),
});

/** True when `a` is a higher dotted version than `b` (up to four numeric parts). */
function higherVersion(a: string, b: string): boolean {
  const pa = a.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

export function computeReleaseDiff(prev: Manifest, curr: Manifest): ReleaseDiff {
  const permissions = diffSets(plainPermissions(prev), plainPermissions(curr));
  const optionalPermissions = diffSets([...new Set(strings(prev.optional_permissions))].sort(), [...new Set(strings(curr.optional_permissions))].sort());
  const hosts = diffSets(hostsOf(prev), hostsOf(curr));
  const warnings = diffSets(installWarnings(prev), installWarnings(curr));

  const other: string[] = [];
  const same = (key: string) => stable(prev[key]) === stable(curr[key]);
  if (prev.manifest_version !== undefined && curr.manifest_version !== undefined && prev.manifest_version !== curr.manifest_version) {
    other.push(`manifest_version changed from ${String(prev.manifest_version)} to ${String(curr.manifest_version)}`);
  }
  if (!same("content_security_policy") && (prev.content_security_policy || curr.content_security_policy)) other.push("content_security_policy changed");
  if (!same("externally_connectable") && curr.externally_connectable) other.push("externally_connectable changed: other sites or extensions may now message this extension");
  if (!same("web_accessible_resources") && (prev.web_accessible_resources || curr.web_accessible_resources)) other.push("web_accessible_resources changed: pages can request a different set of your files");
  if (!same("background") && (prev.background || curr.background)) other.push("background changed");
  if (!same("minimum_chrome_version") && curr.minimum_chrome_version) other.push(`minimum_chrome_version is now ${String(curr.minimum_chrome_version)}`);

  const previousVersion = typeof prev.version === "string" ? prev.version : undefined;
  const version = typeof curr.version === "string" ? curr.version : undefined;
  const versionNotIncreased = Boolean(previousVersion && version && !higherVersion(version, previousVersion));

  const unchanged =
    permissions.added.length + permissions.removed.length + optionalPermissions.added.length + optionalPermissions.removed.length +
      hosts.added.length + hosts.removed.length + warnings.added.length + warnings.removed.length + other.length === 0;

  return {
    ...(previousVersion ? { previousVersion } : {}),
    ...(version ? { version } : {}),
    permissions,
    optionalPermissions,
    hosts,
    warnings,
    other,
    needsReapproval: warnings.added.length > 0,
    versionNotIncreased,
    unchanged,
  };
}

/** A short report for the terminal. Empty when nothing changed. */
export function formatReleaseDiff(diff: ReleaseDiff): string {
  const lines: string[] = [];
  const head = diff.previousVersion && diff.version ? `Compared with the published ${diff.previousVersion} (this build is ${diff.version})` : "Compared with the published release";
  const list = (label: string, items: string[]) => items.length > 0 && lines.push(`  ${label}: ${items.join(", ")}`);
  list("Permissions added", diff.permissions.added);
  list("Permissions removed", diff.permissions.removed);
  list("Optional permissions added", diff.optionalPermissions.added);
  list("Optional permissions removed", diff.optionalPermissions.removed);
  list("Hosts added", diff.hosts.added);
  list("Hosts removed", diff.hosts.removed);
  for (const o of diff.other) lines.push(`  ${o}`);
  if (diff.versionNotIncreased) lines.push(`  Version ${diff.version} is not higher than the published ${diff.previousVersion}; the store will refuse the upload.`);
  const out: string[] = [head + (lines.length === 0 && diff.warnings.added.length === 0 && diff.warnings.removed.length === 0 ? ": no changes in permissions or hosts." : ":"), ...lines];
  if (diff.warnings.added.length > 0) {
    out.push("  Users will see new warnings, and Chrome turns the extension off for them until they accept:");
    for (const w of diff.warnings.added) out.push(`    + ${w}`);
  }
  if (diff.warnings.removed.length > 0) {
    out.push("  Warnings that go away:");
    for (const w of diff.warnings.removed) out.push(`    - ${w}`);
  }
  if (diff.warnings.added.length === 0 && (diff.permissions.added.length > 0 || diff.hosts.added.length > 0)) {
    out.push("  No new install warning: updates will apply without asking users.");
  }
  return out.join("\n");
}
