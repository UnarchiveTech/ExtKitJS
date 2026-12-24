import type { AuditFinding } from "./index";

/**
 * Checks for what stores usually question in review: sensitive permissions, access to every website, a `tabs`
 * permission that `activeTab` could replace, and a missing 128 px icon. Every finding is advice (`warn` or `info`),
 * never an error, because these are review risks and not manifest mistakes.
 */

/** Permissions a store reviewer asks about, with the reason that is usually given. */
const SENSITIVE_PERMISSIONS: Record<string, string> = {
  debugger: "attaches to pages and can read and change anything in them",
  nativeMessaging: "talks to a program installed on the user's computer",
  history: "reads the browsing history",
  cookies: "reads and changes cookies, including login sessions",
  webRequestBlocking: "can block or change every request the browser makes",
  management: "lists, disables and uninstalls other extensions",
  proxy: "changes how all of the browser's traffic is routed",
  pageCapture: "saves whole pages as they are shown",
  tabCapture: "captures the content of tabs",
  desktopCapture: "captures the screen",
  clipboardRead: "reads what the user copied",
};

export interface StoreRiskInput {
  manifest: Record<string, unknown>;
  /** Match patterns of the content scripts (from the manifest and the entrypoints). */
  contentMatches: string[];
  /** Permissions found in use in the code, so a sensitive one that is not used can be called out. */
  detectedApis: ReadonlySet<string>;
  /** True when every use of `chrome.tabs` in the code works without the `tabs` permission. */
  tabsUsedOnlyWithoutPermission: boolean;
  /** The browser target is Chromium-based, where the Chrome Web Store icon rules apply. */
  chromium: boolean;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** A match pattern that covers every website (or every http/https one). */
export function isBroadPattern(pattern: string): boolean {
  return pattern === "<all_urls>" || /^(\*|https?|wss?):\/\/\*\/\*$/.test(pattern);
}

export function storeRiskFindings(input: StoreRiskInput): AuditFinding[] {
  const { manifest } = input;
  const findings: AuditFinding[] = [];
  const permissions = strings(manifest.permissions);

  for (const perm of permissions) {
    const why = Object.hasOwn(SENSITIVE_PERMISSIONS, perm) ? SENSITIVE_PERMISSIONS[perm] : undefined;
    if (!why) continue;
    findings.push({
      level: "warn",
      code: "SENSITIVE_PERMISSION",
      message: `"${perm}" ${why}. Stores ask for a written reason for it${
        input.detectedApis.has(perm) ? "" : ", and no call that needs it was found in the code"
      }.`,
      fix: `Keep it only if the extension cannot work without it, explain why in the store's permission justification, or move it to \`optional_permissions\` and request it when the user needs the feature.`,
    });
  }

  const hostPermissions = strings(manifest.host_permissions);
  // MV2 lists host patterns in `permissions`, MV3 in `host_permissions`.
  const broadHosts = [...hostPermissions, ...permissions].filter(isBroadPattern);
  if (broadHosts.length > 0) {
    findings.push({
      level: "warn",
      code: "BROAD_HOST_ACCESS",
      message: `The host access ${broadHosts.map((h) => `"${h}"`).join(", ")} gives access to every website, which slows store review and shows users a broad warning.`,
      fix: `List only the sites the extension needs, use "activeTab" for pages the user clicks on, or move the broad pattern to \`optional_host_permissions\`.`,
    });
  }

  const broadContent = [...new Set(input.contentMatches.filter(isBroadPattern))];
  // The content scripts already show up in the host warning when host_permissions is broad; do not repeat it.
  if (broadContent.length > 0 && broadHosts.length === 0) {
    findings.push({
      level: "warn",
      code: "BROAD_HOST_ACCESS",
      message: `A content script matches ${broadContent.map((h) => `"${h}"`).join(", ")}, so it runs on every website and the store shows a broad access warning.`,
      fix: `Narrow \`matches\` to the sites it needs, or inject it from the background with \`chrome.scripting\` after the user acts (with "activeTab").`,
    });
  }

  const ec = manifest.externally_connectable;
  if (ec && typeof ec === "object" && !Array.isArray(ec)) {
    const broadConnect = strings((ec as { matches?: unknown }).matches).filter(isBroadPattern);
    if (broadConnect.length > 0) {
      findings.push({
        level: "warn",
        code: "BROAD_EXTERNALLY_CONNECTABLE",
        message: `externally_connectable.matches ${broadConnect.map((h) => `"${h}"`).join(", ")} lets any website send messages to the extension.`,
        fix: `List only the sites that need to talk to the extension, and check the sender in \`onMessageExternal\`.`,
      });
    }
  }

  if (permissions.includes("tabs") && input.tabsUsedOnlyWithoutPermission) {
    findings.push({
      level: "info",
      code: "TABS_PERMISSION_NARROWER",
      message: `The code uses \`chrome.tabs\` only in ways that work without the "tabs" permission. The permission is needed only to read a tab's url, title or favicon, and it shows users a "read your browsing history" warning.`,
      fix: `If you do not read those fields, remove "tabs". If you read them only after a click, use "activeTab" instead.`,
    });
  }

  if (input.chromium) {
    const icons = manifest.icons;
    const hasIconsObject = icons !== null && typeof icons === "object" && !Array.isArray(icons);
    if (hasIconsObject && !Object.hasOwn(icons as object, "128")) {
      findings.push({
        level: "warn",
        code: "MISSING_ICON_128",
        file: "manifest.json",
        message: `manifest.icons has no 128 px icon, which the Chrome Web Store and Edge Add-ons require.`,
        fix: `Add a 128x128 PNG as "128" in \`icons\` (or let the auto-icons module generate the sizes).`,
      });
    }
  }

  return findings;
}
