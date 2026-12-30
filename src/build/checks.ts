// Store and cross-browser checks that run after every build, for the target that was just built.
// `auditExtension` does the work; this file adds the rule each finding comes from, a one-line fix, the
// `checks` config (level and ignore list), and the text that is printed.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { auditExtension } from "../quality";
import { own } from "../util/own";
import { analyzeBackgroundSize, analyzeContentSize, analyzePageSize, type OutputInputs } from "./size";
import { getLastPublishedManifestPath } from "../publish";
import type { BuildFinding, ChecksConfig, DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";

interface Guide {
  /** The store policy, browser limit or platform rule the check comes from. */
  rule: string;
  /** What to change. One line. */
  fix: string;
}

const CWS = "Chrome Web Store program policies";
const SAFARI = "Apple's Safari web extension compatibility notes";

export const FINDING_GUIDE: Record<string, Guide> = {
  MISSING_PERMISSION: { rule: "Chrome and Firefox: an API call without its permission fails at runtime", fix: 'Add the permission to `manifest.permissions` in extkit.config, or use `optional_permissions` and request it when needed.' },
  MAYBE_MISSING_PERMISSION: { rule: "Chrome hides tab.url, tab.title and tab.favIconUrl from extensions without the tabs permission", fix: 'Add "tabs" if you read those fields; "activeTab" is narrower for a click-triggered action.' },
  NEW_INSTALL_WARNING: { rule: "Chrome turns an extension off for existing users when an update adds an install warning, until they accept", fix: "Move the permission or host to `optional_permissions` / `optional_host_permissions`, or narrow the host, to ship without a new prompt." },
  VERSION_NOT_INCREASED: { rule: "Stores refuse an upload whose version is not higher than the published one", fix: "Raise `version` in package.json or `manifest.version`." },
  LARGE_CONTENT_SCRIPT: { rule: "A content script is downloaded, parsed and run in every page that matches it, so its size is paid per page load", fix: "Load the heavy part with import() only when the page needs it, move the work to the background and message it, or raise `checks.contentScriptKb` if the size is intended." },
  LARGE_BACKGROUND: { rule: "A service worker is parsed again every time the browser wakes it, so its size is paid on each wake", fix: "Load rarely used code with import() inside the handler that needs it, drop heavy libraries from the background, or raise `checks.backgroundKb` if the size is intended." },
  LARGE_PAGE: { rule: "An extension page downloads and runs all its JavaScript, shared chunks included, each time it opens", fix: "Split the heavy part with import() so the page shows first, or raise `checks.pageKb` if the size is intended." },
  HEAVY_DEPENDENCY: { rule: "Some common packages are large for what a content script uses them for", fix: "Switch to the lighter option named in the message, or import only the functions you use." },
  DUPLICATE_DEPENDENCY: { rule: "Two copies of one package in a bundle are code the user downloads twice", fix: "Make the versions agree (`bun pm ls <pkg>` shows who needs which), or add an `overrides` entry in package.json." },
  HOST_PERMISSION_SUGGESTED: { rule: "An extension page or background that fetches another site is subject to that site's CORS rules unless a host permission covers it", fix: 'Add the pattern to host_permissions (or optional_host_permissions) if the request fails with a CORS error.' },
  UNUSED_PERMISSION: { rule: `${CWS}: request the narrowest permissions needed`, fix: "Remove it from `manifest.permissions` if nothing uses it (a wrapper library may call it)." },
  SENSITIVE_PERMISSION: { rule: `${CWS}: sensitive permissions need a written justification and are reviewed more closely`, fix: "Keep it only if the extension cannot work without it, explain why in the store's permission justification, or move it to `optional_permissions`." },
  BROAD_HOST_ACCESS: { rule: `${CWS}: request access to the narrowest set of sites needed; access to every site is reviewed more slowly`, fix: 'List only the sites you need, use "activeTab", or move the broad pattern to `optional_host_permissions`.' },
  BROAD_EXTERNALLY_CONNECTABLE: { rule: "A broad externally_connectable.matches lets any website send messages to the extension", fix: "List only the sites that need to talk to the extension, and check the sender in `onMessageExternal`." },
  TABS_PERMISSION_NARROWER: { rule: "The tabs permission shows users a browsing-history warning, and is needed only to read tab.url, tab.title and tab.favIconUrl", fix: 'Remove "tabs" if you do not read those fields, or use "activeTab" for a click-triggered action.' },
  MISSING_ICON_128: { rule: "The Chrome Web Store and Edge Add-ons require a 128 px icon", fix: 'Add a 128x128 PNG as "128" in `icons`, or let the auto-icons module generate the sizes.' },
  SHRINK_PREVIEW: { rule: "A permission nothing uses widens what users must trust, but a wrapper library can hide a real use", fix: "Check that none is used through a wrapper, then run `extkit audit --fix --shrink`." },
  SHRINK_NOTHING: { rule: "No declared permission looks unused", fix: "Nothing to change; run it again after removing code that used a permission." },
  FIREFOX_DATA_COLLECTION: { rule: "addons.mozilla.org requires a data collection declaration (data_collection_permissions) from every new extension, since 3 November 2025", fix: 'Add `browser_specific_settings.gecko.data_collection_permissions`: { required: ["none"] } when nothing is collected, or list the categories.' },
  MV3_EVAL_BLOCKED: { rule: "MV3 extension-pages CSP blocks eval and new Function", fix: "Replace `eval` / `new Function` with plain code or JSON.parse; load templates at build time." },
  CSP_UNSAFE_EVAL: { rule: "MV3 content_security_policy cannot contain 'unsafe-eval'", fix: "Remove `unsafe-eval` from `content_security_policy.extension_pages`." },
  REMOTE_SCRIPT_URL: { rule: `${CWS}: no remotely hosted code`, fix: "Bundle the script into the extension instead of loading it from a URL." },
  WAR_CODE_ALL_URLS: { rule: "A script or page in web_accessible_resources with <all_urls> can be loaded by any website", fix: "Set `unlistedMatches` to only the sites that need it." },
  MV3_WORLD_MAIN: { rule: "A MAIN-world script shares the page's JavaScript with the page", fix: 'Use the default isolated world unless the script must touch page variables.' },
  SW_NON_TOPLEVEL_LISTENER: { rule: "MV3 service workers wake only for listeners registered in the first turn", fix: "Move `addListener` calls to the top level, before any `await` or timer." },
  CONTENT_MATCH_HOST_PERMISSION: { rule: "Chrome MV3: fetches from the background need host_permissions", fix: "Add the origin to `manifest.host_permissions` if the background or a page fetches it." },
  PERMISSION_ESCALATION: { rule: `${CWS}: new permissions disable the extension until users accept them`, fix: "Move it to `optional_permissions`, or note it in the release notes." },
  HOST_PERMISSION_ESCALATION: { rule: `${CWS}: new host access disables the extension until users accept it`, fix: "Narrow the host pattern, or use `optional_host_permissions`." },
  FIREFOX_UNSUPPORTED_PERMISSION: { rule: "Firefox does not support this permission", fix: "Remove it from the Firefox build; use `sidebar_action` for sidebars." },
  FIREFOX_FILE_ACCESS: { rule: "Firefox 153+ treats file:// access as a separate permission the user must enable", fix: "Detect it with `extension.isAllowedFileSchemeAccess()` and point users to your options page." },
  FIREFOX_MATCH_PATTERN_PORT: { rule: "Firefox does not support a port in match patterns", fix: 'Drop the port: "http://localhost/*" matches any port.' },
  FIREFOX_USERSCRIPTS_OPTIONAL: { rule: "Firefox allows `userScripts` only as an optional permission", fix: "Declare it in `optional_permissions` and request it with `permissions.request()`." },
  ANDROID_UNSUPPORTED_API: { rule: "Firefox for Android lacks this API", fix: "Guard the call with `if (browser.<api>)` or skip it on Android." },
  MISSING_DESCRIPTION: { rule: "The stores show the description as the summary, and Safari will not load a manifest without one", fix: "Set `manifest.description` (or a `__MSG_` key) in extkit.config." },
  MISSING_DEFAULT_LOCALE: { rule: "Chrome refuses an extension whose default_locale has no messages file", fix: "Add _locales/<locale>/messages.json for the default locale, or remove `default_locale`." },
  CWS_NAME_TOO_LONG: { rule: "The store listing limit on the extension name for this browser", fix: "Shorten `manifest.name` to the limit in the message." },
  CWS_DESCRIPTION_TOO_LONG: { rule: "The store listing limit on the manifest description for this browser", fix: "Shorten `manifest.description`; put the long text in the store listing." },
  INVALID_SCREENSHOT_SIZE: { rule: "The store requires screenshots of fixed sizes for this browser", fix: "Re-export the screenshot at the size named in the message." },
  COMMANDS_TOO_MANY_SHORTCUTS: { rule: "Chrome allows at most four suggested shortcuts", fix: "Remove a command, or let users assign it." },
  INVALID_COMMAND_SHORTCUT: { rule: "Shortcuts need a modifier and a key in Chrome's format", fix: 'Use a form like "Ctrl+Shift+Y".' },
  RESERVED_COMMAND_SHORTCUT: { rule: "The browser reserves this shortcut", fix: "Pick a different key combination." },
  SAFARI_UNSUPPORTED_PERMISSION: { rule: SAFARI, fix: "Remove the permission for the Safari build." },
  SAFARI_OFFSCREEN_MIN_VERSION: { rule: SAFARI, fix: "Raise the minimum Safari version to 27.3, or avoid offscreen documents." },
  SAFARI_FILE_SCHEME_IGNORED: { rule: SAFARI, fix: "Remove file: patterns for Safari." },
  SAFARI_UPDATE_URL: { rule: SAFARI, fix: "Remove `update_url`; the App Store delivers updates." },
  SAFARI_EXTERNALLY_CONNECTABLE_IDS: { rule: SAFARI, fix: "Use `externally_connectable.matches` only." },
  SAFARI_GECKO_KEY: { rule: SAFARI, fix: "Remove `browser_specific_settings.gecko` from the Safari build." },
  SAFARI_DYNAMIC_URL_WAR: { rule: SAFARI, fix: "Set `use_dynamic_url` to false for Safari." },
  AUDIT_FIX_MANUAL: { rule: "The permissions array is built at runtime, so it cannot be edited automatically", fix: "Add the suggested permissions to the manifest by hand." },
  MISSING_ARCHIVE_MANIFEST: { rule: "A store package must contain manifest.json at its root", fix: "Pack the build folder itself, not its parent." },
  INVALID_ARCHIVE_MANIFEST: { rule: "A store package must contain a readable manifest.json", fix: "Rebuild and pack again." },
  INVALID_EXTERNALLY_CONNECTABLE: { rule: "Chrome expects `externally_connectable` to be an object of match patterns and extension IDs", fix: "Use `{ matches: [...], ids: [...] }` with arrays of strings." },
  INVALID_WAR_SHAPE: { rule: "MV2 lists web_accessible_resources as strings; MV3 as { resources, matches } objects", fix: "Use the shape of the manifest version you target." },
  LOCALE_MISSING_KEY: { rule: "A missing translation falls back to the default language in the browser", fix: "Add the key to the locale file." },
  MISSING_MANIFEST_MSG_KEY: { rule: "Chrome refuses a manifest that refers to a message that does not exist", fix: "Add the key to the default locale's messages.json." },
  STORE_KEYWORDS_TOO_LONG: { rule: "App Store Connect limit on keywords", fix: "Shorten the keywords in store-listing/<lang>.md." },
  STORE_PROMO_TEXT_TOO_LONG: { rule: "App Store Connect limit on promotional text", fix: "Shorten `promoText` in store-listing/<lang>.md." },
  STORE_SUBTITLE_TOO_LONG: { rule: "App Store Connect limit on the subtitle", fix: "Shorten `subtitle` in store-listing/<lang>.md." },
  MV2_INVALID_ACTION: { rule: "MV2 has no `action` key; the toolbar button is `browser_action`", fix: "Use `browser_action`, or build for MV3." },
  MV2_INVALID_HOST_PERMISSIONS: { rule: "MV2 has no `host_permissions` key; hosts go in `permissions`", fix: "Move the host patterns into `permissions`, or build for MV3." },
  INVALID_OAUTH2: { rule: "Chrome needs `oauth2.client_id` (a string) and `scopes` (an array of strings)", fix: "Set a non-empty `client_id` and list `scopes` as strings." },
  NO_ENTRYPOINTS: { rule: "An extension needs at least one entrypoint", fix: "Add a file under entrypoints/ (for example background.ts)." },
  WEBMCP_INVALID_NAME: { rule: "W3C WebMCP: tool names must be 1-128 characters matching [A-Za-z0-9_.-]", fix: "Rename the tool in `defineAgentTool({ name })` to match `[A-Za-z0-9_.-]{1,128}`." },
  WEBMCP_DUPLICATE_NAME: { rule: "W3C WebMCP: tool names must be unique within an extension", fix: "Give each `defineAgentTool` call a unique `name`." },
  WEBMCP_MISSING_DESCRIPTION: { rule: "W3C WebMCP: agents select tools based on `description`", fix: "Add a clear description (at least 10 characters) to `defineAgentTool`." },
  WEBMCP_MISSING_SCHEMA: { rule: "W3C WebMCP: tools should declare a JSON Schema for arguments", fix: "Add `inputSchema: { type: 'object', properties: { ... } }` to `defineAgentTool`." },
  WEBMCP_UNSTRICT_SCHEMA: { rule: "Agent safety: consequential/destructive tools should reject unknown arguments", fix: "Set `additionalProperties: false` on the tool's `inputSchema`." },
  WEBMCP_DESTRUCTIVE_NO_GUARD: { rule: "Agent safety: destructive or consequential actions should confirm with the user", fix: "Call `context?.requestUserInteraction(...)` inside `execute`, or mark `annotations.readOnlyHint: true` if read-only." },
  WEBMCP_NETWORK_NO_HINT: { rule: "W3C WebMCP: network-calling tools should disclose external interaction", fix: "Set `annotations: { openWorldHint: true }` (or `consequentialHint: true`)." },
  WEBMCP_UNTRUSTED_OUTPUT_NO_HINT: { rule: "W3C WebMCP: page DOM content is untrusted and may contain prompt injections", fix: "Set `annotations: { untrustedContentHint: true }` on tools that return page content." },
};

export function enrichFinding(f: BuildFinding): BuildFinding {
  const guide = own(FINDING_GUIDE, f.code);
  return guide ? { ...f, rule: f.rule ?? guide.rule, fix: f.fix ?? guide.fix } : f;
}

const RANK = { info: 0, warn: 1, error: 2 } as const;

/** Findings the project asked to hear about: not ignored, and above `info` unless `showInfo` is set. */
export function selectFindings(findings: BuildFinding[], checks: ChecksConfig | undefined): BuildFinding[] {
  const ignore = new Set(checks?.ignore ?? []);
  return findings
    .filter((f) => !ignore.has(f.code))
    .filter((f) => checks?.showInfo || f.level !== "info")
    .map(enrichFinding);
}

export interface BuildChecksInput {
  /** The config this build resolved (its `outDir` is the final one). */
  config: ResolvedExtkitConfig;
  entrypoints: DiscoveredEntrypoint[];
  manifestPath: string;
  /** What went into each content script file; the size advice is skipped when absent (cached passes). */
  contentSizes?: OutputInputs[];
  backgroundSizes?: OutputInputs[];
  pageSizes?: OutputInputs[];
}

/**
 * The manifest saved by the last `extkit publish` for this browser (or the unscoped one), so a build can say what the
 * update changes for users. Undefined when nothing was published from this project yet.
 */
export function lastPublishedManifest(rootDir: string, browser: string): string | undefined {
  const store = browser === "chrome" || browser === "firefox" || browser === "edge" ? browser : undefined;
  const candidates = [...(store ? [getLastPublishedManifestPath(rootDir, store), getLastPublishedManifestPath(rootDir, store, "listed")] : []), getLastPublishedManifestPath(rootDir)];
  return candidates.find((p) => existsSync(p));
}

/** Runs the audit for the target that was just built. Never throws for a finding; `failOnChecks` decides that. */
export async function runBuildChecks(input: BuildChecksInput): Promise<BuildFinding[]> {
  if (input.config.checks?.level === "off") return [];
  const prevManifestPath = lastPublishedManifest(input.config.rootDir, input.config.browser);
  const report = await auditExtension(input.config.rootDir, {
    manifestPath: input.manifestPath,
    ...(prevManifestPath ? { prevManifestPath } : {}),
    resolved: { config: input.config, entrypoints: input.entrypoints },
  });
  const sizeOptions = {
    ...(input.config.checks?.contentScriptKb ? { contentScriptKb: input.config.checks.contentScriptKb } : {}),
    ...(input.config.checks?.backgroundKb ? { backgroundKb: input.config.checks.backgroundKb } : {}),
    ...(input.config.checks?.pageKb ? { pageKb: input.config.checks.pageKb } : {}),
  };
  const size: BuildFinding[] = [];
  if (input.contentSizes && input.contentSizes.length > 0) {
    try {
      const manifest = (await Bun.file(input.manifestPath).json()) as Record<string, unknown>;
      size.push(...analyzeContentSize({ outDir: dirname(input.manifestPath), manifest, outputs: input.contentSizes, options: sizeOptions }));
    } catch {
      // No readable manifest: the audit above already reports that.
    }
  }
  if (input.backgroundSizes && input.backgroundSizes.length > 0) size.push(...analyzeBackgroundSize({ outputs: input.backgroundSizes, options: sizeOptions }));
  if (input.pageSizes && input.pageSizes.length > 0) size.push(...analyzePageSize({ outputs: input.pageSizes, options: sizeOptions }));
  return selectFindings([...report.findings, ...size], input.config.checks);
}

/** A readable block for the terminal. `previouslyShown` holds keys already printed in this dev session. */
export function formatBuildFindings(
  target: string,
  findings: BuildFinding[],
  previouslyShown?: Set<string>,
): string | undefined {
  const fresh = previouslyShown
    ? findings.filter((f) => {
        // Without the target: the same finding in chrome, firefox and edge is shown once, for the first target built.
        const key = `${f.code}|${f.file ?? ""}|${f.message}`;
        if (previouslyShown.has(key)) return false;
        previouslyShown.add(key);
        return true;
      })
    : findings;
  if (fresh.length === 0) return undefined;
  const lines = [`[extkit] ${target}: ${fresh.length} ${fresh.length === 1 ? "finding" : "findings"}`];
  for (const f of [...fresh].sort((a, b) => RANK[b.level] - RANK[a.level])) {
    lines.push(`  ${f.level} ${f.code}${f.file ? ` (${f.file})` : ""}: ${f.message}`);
    if (f.rule) lines.push(`    rule: ${f.rule}`);
    if (f.fix) lines.push(`    fix:  ${f.fix}`);
  }
  lines.push('  Silence one with `checks: { ignore: ["CODE"] }` in extkit.config; turn all off with `checks: { level: "off" }`.');
  return lines.join("\n");
}

export const DEFAULT_FAIL_ON = ["MISSING_PERMISSION"];

/**
 * What stops the build: any error-level finding when `checks.level` is "error", and the codes in `checks.failOn`
 * (default: a missing permission) at any level. Nothing fails when the checks are off.
 */
export function failingFindings(findings: BuildFinding[], checks: ChecksConfig | undefined): BuildFinding[] {
  if (checks?.level === "off") return [];
  const failOn = new Set(checks?.failOn ?? DEFAULT_FAIL_ON);
  return findings.filter((f) => (checks?.level === "error" && f.level === "error") || failOn.has(f.code));
}
