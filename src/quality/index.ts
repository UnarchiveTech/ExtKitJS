import { isOtherAppsFile } from "../build/apps";
import { addManifestPermissions } from "./config-patch";
import { existsSync } from "node:fs";
import { scanSorted } from "../util/sorted-fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { readBuiltLocales, resolveManifestMsg } from "../build/assets";
import { loadConfig, type LoadConfigOverrides } from "../config";
import type { DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";
import { discoverEntrypoints } from "../build/entrypoints";
import { STORE_LIMITS, readDetailedListingMetadata, scanLocaleScreenshots, utf8Bytes } from "../publish/listing";
import { readZipEntry } from "../publish/pack";
import { own } from "../util/own";
import { anyHostPatternCovers } from "./host-match";
import { COMPONENT_FILE, analyzeApiUsageCached, declaredPermissionUsed, scriptCodeOf, isSoftUse, permissionForApi, permissionSatisfied } from "./permission-usage";
import { computeReleaseDiff, type ReleaseDiff } from "./release-diff";
import { removePermissionsFromConfig } from "./shrink";
import { storeRiskFindings } from "./store-risk";
import { auditWebMcpTools, inspectAgentToolRecords } from "./webmcp-audit";

const API_TO_PERMISSION: Record<string, string> = {
  storage: "storage",
  tabs: "tabs",
  cookies: "cookies",
  history: "history",
  bookmarks: "bookmarks",
  alarms: "alarms",
  notifications: "notifications",
  scripting: "scripting",
  sidePanel: "sidePanel",
  declarativeNetRequest: "declarativeNetRequest",
  webRequest: "webRequest",
  contextMenus: "contextMenus",
  offscreen: "offscreen",
  userScripts: "userScripts",
  publicSuffix: "publicSuffix",
  webNavigation: "webNavigation",
};

export interface AuditFinding {
  level: "error" | "warn" | "info";
  code: string;
  message: string;
  file?: string;
  /** One line saying what to change. */
  fix?: string;
}

export interface AuditOptions extends LoadConfigOverrides {
  prevManifestPath?: string | undefined;
  archivePath?: string;
  manifestPath?: string;
  strict?: boolean;
  baselinePath?: string | undefined;
  fix?: boolean;
  /**
   * Preview removing permissions that are declared but never used; with `fix` it removes them from the config. A
   * wrapper library the scan cannot see through can hide a real use, so nothing is removed without `fix`.
   */
  shrink?: boolean;
  /**
   * A build that has already resolved the config and found the entrypoints passes them in, so the audit does not
   * load the config again (which would run the user's `config:resolved` hook and modules a second time).
   */
  resolved?: { config: ResolvedExtkitConfig; entrypoints: DiscoveredEntrypoint[] };
}

export interface AuditReport {
  ok: boolean;
  detectedApis: string[];
  declaredPermissions: string[];
  suggestedPermissions: string[];
  unusedDeclaredPermissions: string[];
  escalatedPermissions: string[];
  escalatedHostPermissions: string[];
  appliedFixes?: string[];
  /** Permissions `shrink` removed from the config (only with `fix`). */
  removedPermissions?: string[];
  /** What changes for users compared with `prevManifestPath`; present only when a previous manifest was given and found. */
  releaseDiff?: ReleaseDiff;
  findings: AuditFinding[];
}

const SOURCE_GLOB = "**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,vue,svelte,astro}";

/** Whether a file under the source folder is part of the extension (not a build output, dependency, test, mock or type file). */
/** The folder under `srcDir` that holds the build output (`dist-extkit/` for `outDir: "dist-extkit/chrome-mv3"`), or undefined. */
function outputFolderUnder(srcDir: string, outDir: string): string | undefined {
  const rel = relative(resolve(srcDir), resolve(outDir)).replaceAll("\\", "/");
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split("/")[0];
}

function isAuditedSource(rel: string, outputFolder?: string): boolean {
  if (outputFolder && (rel === outputFolder || rel.startsWith(`${outputFolder}/`))) return false;
  return !(
    rel.startsWith("dist/") ||
    rel.startsWith("dist\\") ||
    rel.startsWith(".extension") ||
    rel.includes("node_modules") ||
    rel.includes(".extkit") ||
    // Tests, mocks, stories and type files are not part of the extension: a mock of `chrome.cookies` needs no permission.
    /(^|\/)(tests?|__tests__|__mocks__|e2e)\//.test(rel) ||
    /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/.test(rel) ||
    rel.endsWith(".d.ts")
  );
}

export async function auditExtension(
  rootDir = process.cwd(),
  options: AuditOptions = {},
): Promise<AuditReport> {
  const config = options.resolved?.config ?? (await loadConfig(rootDir, options));
  const entrypoints = options.resolved?.entrypoints ?? (await discoverEntrypoints(config.entrypointsDir));
  const findings: AuditFinding[] = [];
  const detectedApis = new Set<string>();
  /** Where each permission's API is first called, so a finding can point at it. */
  const firstUse = new Map<string, { file: string; line: number; call: string; soft: boolean }>();
  /**
   * Permissions with a certain call (read from the syntax tree, not only looked at), and those seen only in ways that
   * may not run: a feature check (`if (chrome.sidePanel)`) or a file that did not parse and was read by pattern. A
   * permission seen only the second way is a warning, never an error that stops the build.
   */
  const certainApis = new Set<string>();
  const uncertainApis = new Set<string>();
  /** `fetch()` calls to a literal address, outside content scripts (which follow the page's rules, not the extension's). */
  const fetchUses: Array<{ file: string; line: number; url: string }> = [];

  /** The project uses the extkitjs storage wrapper, which needs "storage" without calling it directly. */
  let usesStorageWrapper = false;
  const glob = new Bun.Glob(SOURCE_GLOB);
  const outputFolder = outputFolderUnder(config.srcDir, config.outDir);
  // Sorted, so the "first use" a finding points at is the same on every machine, and with forward slashes.
  for (const rawRel of await scanSorted(glob, { cwd: config.srcDir, onlyFiles: true })) {
    const rel = rawRel.replaceAll("\\", "/");
    // A build output inside the source folder (a custom `outDir`) is generated code, not the extension's own.
    if (!isAuditedSource(rel, outputFolder)) continue;
    // The code of the other apps is not part of this build, so what it calls needs no permission here.
    if (config.app && isOtherAppsFile(join(config.srcDir, rel), config.app.appsDir, config.app.name)) continue;

    const fullPath = join(config.srcDir, rel);
    const code = scriptCodeOf(rel, await Bun.file(fullPath).text());
    // A component file is read as TypeScript, which also accepts plain JavaScript.
    const parseName = COMPONENT_FILE.test(rel) ? `${rel}.ts` : rel;
    if (/from\s+["'](?:extkitjs|extkit)\/storage["']/.test(code)) usesStorageWrapper = true;
    const codeForScan = withoutCommentsAndStrings(code);

    // Read the syntax tree for the exact calls; a file that does not parse falls back to the pattern scan below.
    let usage: ReturnType<typeof analyzeApiUsageCached> | undefined;
    try {
      usage = analyzeApiUsageCached(parseName, code);
    } catch {
      usage = undefined;
    }
    if (usage) {
      if (!/(^|\/)[^/]*\.content\.|(^|\/)content(\/|\.)/.test(rel)) {
        for (const f of usage.fetches) fetchUses.push({ file: rel, line: f.line, url: f.url });
      }
      for (const use of usage.uses) {
        const perm = permissionForApi(use.path);
        if (perm) {
          detectedApis.add(perm);
          (use.guard ? uncertainApis : certainApis).add(perm);
          const soft = isSoftUse(use.path);
          const seen = firstUse.get(perm);
          if (!seen || (seen.soft && !soft)) firstUse.set(perm, { file: rel, line: use.line, call: use.path.join("."), soft });
        }
        const api = use.path[0];
        if (
          config.browser === "firefox-android" &&
          api &&
          ["sidePanel", "sidebarAction", "windows", "commands", "devtools", "omnibox"].includes(api)
        ) {
          findings.push({
            level: "warn",
            code: "ANDROID_UNSUPPORTED_API",
            file: rel,
            message: `\`${api}\` API is not supported on Firefox for Android.`,
          });
        }
      }
    }
    for (const match of usage ? [] : codeForScan.matchAll(/\b(?:chrome|browser)\.([a-zA-Z0-9_]+)(?:\.([a-zA-Z0-9_]+))?\b/g)) {
      const api = match[1];
      const member = match[2];
      if (api === "tabs") {
        const noPermTabMembers = new Set([
          "create",
          "update",
          "remove",
          "reload",
          "sendMessage",
          "connect",
          "highlight",
          "move",
          "duplicate",
          "goBack",
          "goForward",
          "onActivated",
          "onRemoved",
          "onCreated",
        ]);
        if (!member || !noPermTabMembers.has(member)) {
          { const p = "tabs"; detectedApis.add(p); uncertainApis.add(p); }
        }
      } else if (api && own(API_TO_PERMISSION, api)) {
        { const p = own(API_TO_PERMISSION, api)!; detectedApis.add(p); uncertainApis.add(p); }
      }
      if (
        config.browser === "firefox-android" &&
        api &&
        ["sidePanel", "sidebarAction", "windows", "commands", "devtools", "omnibox"].includes(api)
      ) {
        findings.push({
          level: "warn",
          code: "ANDROID_UNSUPPORTED_API",
          file: rel,
          message: `\`${api}\` API is not supported on Firefox for Android.`,
        });
      }
    }

    // Detect bracketed (`chrome["cookies"]`) and destructured (`const { cookies } = chrome`) wrapper access
    for (const bMatch of usage ? [] : code.matchAll(/\b(?:chrome|browser)\s*\[\s*["'`]([a-zA-Z0-9_]+)["'`]\s*\]/g)) {
      const api = bMatch[1];
      if (api && own(API_TO_PERMISSION, api)) {
        { const p = own(API_TO_PERMISSION, api)!; detectedApis.add(p); uncertainApis.add(p); }
      }
    }
    for (const dMatch of usage ? [] : codeForScan.matchAll(/\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:globalThis\.)?(?:chrome|browser)\b/g)) {
      for (const part of dMatch[1]!.split(",")) {
        const key = part.trim().split(/[:=\s]/)[0]?.trim();
        if (key && own(API_TO_PERMISSION, key)) {
          { const p = own(API_TO_PERMISSION, key)!; detectedApis.add(p); uncertainApis.add(p); }
        }
      }
    }

    if (/\beval\s*\(/.test(code) || /\bnew\s+Function\s*\(/.test(code)) {
      findings.push({
        level: "error",
        code: "MV3_EVAL_BLOCKED",
        file: rel,
        message: "Detected `eval()` or `new Function()`, which is blocked by MV3 CSP.",
      });
    }

    if (/https?:\/\/[^\s"'`]+\.js\b/.test(code)) {
      findings.push({
        level: "warn",
        code: "REMOTE_SCRIPT_URL",
        file: rel,
        message: "Detected remote `.js` URL; Chrome Web Store MV3 rejects remotely hosted code.",
      });
    }

    // The relay lists a tab's frames (`.toFrames(...)`) with webNavigation; sending to one known frame does not need it.
    if (/\bcreateRelayClient\b/.test(codeForScan) && /\.toFrames\s*\(/.test(codeForScan)) {
      detectedApis.add("webNavigation"); certainApis.add("webNavigation");
      if (!firstUse.has("webNavigation")) {
        const at = codeForScan.search(/\.toFrames\s*\(/);
        firstUse.set("webNavigation", { file: rel, line: codeForScan.slice(0, at).split("\n").length, call: "createRelayClient().toFrames", soft: false });
      }
    }

    if (/\bensureOffscreenDocument\s*\(/.test(codeForScan) || /\[\s*["'`]offscreen["'`]\s*\]/.test(code)) {
      detectedApis.add("offscreen"); certainApis.add("offscreen");
    }

    if (
      config.manifestVersion === 3 &&
      /(?:^|[\\/])background(?:[\\/]|$|\.)/.test(rel)
    ) {
      const hasNonTopLevelTimerListener =
        /(?:setTimeout|setInterval)\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>\s*\{[^}]*(?:browser|chrome)\.[a-zA-Z0-9_.]+\.addListener\s*\(/s.test(
          codeForScan,
        ) ||
        /(?:setTimeout|setInterval)\s*\(\s*(?:async\s+)?function\b[^{]*\{[^}]*(?:browser|chrome)\.[a-zA-Z0-9_.]+\.addListener\s*\(/s.test(
          codeForScan,
        );
      const hasAsyncAwaitListener =
        /\basync\b[^{]*\{[^}]*\bawait\b[^}]*(?:browser|chrome)\.[a-zA-Z0-9_.]+\.addListener\s*\(/s.test(
          codeForScan,
        );
      if (hasNonTopLevelTimerListener || hasAsyncAwaitListener) {
        findings.push({
          level: "warn",
          code: "SW_NON_TOPLEVEL_LISTENER",
          file: rel,
          message:
            "Detected event listener registered after `await` or inside async callback/timer in MV3 background; register listeners synchronously at top level so Chrome wakes the service worker.",
        });
      }
    }
  }

  let builtManifest: Record<string, unknown> | undefined;
  if (options.archivePath) {
    try {
      const entry = await readZipEntry(options.archivePath, "manifest.json");
      if (!entry) {
        findings.push({
          level: "error",
          code: "MISSING_ARCHIVE_MANIFEST",
          file: options.archivePath,
          message: `Archive "${options.archivePath}" does not contain manifest.json.`,
        });
      } else {
        builtManifest = JSON.parse(new TextDecoder().decode(entry)) as Record<string, unknown>;
      }
    } catch (err) {
      findings.push({
        level: "error",
        code: "INVALID_ARCHIVE_MANIFEST",
        file: options.archivePath,
        message: `Failed to read manifest.json from "${options.archivePath}": ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } else {
    const builtManifestFile = Bun.file(options.manifestPath ?? join(config.outDir, "manifest.json"));
    if (await builtManifestFile.exists()) {
      try {
        builtManifest = (await builtManifestFile.json()) as Record<string, unknown>;
      } catch {
        // handled below
      }
    }
  }
  const effectiveManifest: Record<string, unknown> = builtManifest ?? (config.manifest as Record<string, unknown>);

  const declaredPermissions = Array.isArray(effectiveManifest.permissions)
    ? effectiveManifest.permissions.filter((p): p is string => typeof p === "string")
    : [];

  if (
    declaredPermissions.includes("sidePanel") &&
    (entrypoints.some((e) => e.kind === "sidepanel") ||
      Boolean(config.manifest.side_panel) ||
      Boolean(config.manifest.sidebar_action))
  ) {
    detectedApis.add("sidePanel"); certainApis.add("sidePanel");
  }

  {
    const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const granted = [...strs(effectiveManifest.host_permissions), ...strs(effectiveManifest.optional_host_permissions), ...declaredPermissions];
    const reported = new Set<string>();
    for (const f of fetchUses) {
      const origin = /^[a-z]+:\/\/[^/?#]+/.exec(f.url)![0];
      if (/^[a-z]+:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(origin) || reported.has(origin)) continue;
      if (anyHostPatternCovers(granted, f.url.endsWith("/") || f.url.length > origin.length ? f.url : `${f.url}/`)) continue;
      reported.add(origin);
      const pattern = `${origin.replace(/^wss?/, (s) => (s === "wss" ? "https" : "http"))}/*`;
      findings.push({
        level: "info",
        code: "HOST_PERMISSION_SUGGESTED",
        file: f.file,
        message: `\`fetch("${f.url.length > 60 ? `${f.url.slice(0, 57)}...` : f.url}")\` at ${f.file}:${f.line} reaches ${origin}, which no host permission covers. Without one the browser applies CORS, so it works only if that server allows requests from the extension.`,
        fix: `If it fails with a CORS error, add "${pattern}" to \`host_permissions\` (or to \`optional_host_permissions\` and request it when needed).`,
      });
    }
  }

  const optionalPermissions = Array.isArray(effectiveManifest.optional_permissions)
    ? effectiveManifest.optional_permissions.filter((p): p is string => typeof p === "string")
    : [];
  // Chrome-only APIs are usually guarded in code that also runs on Firefox and Safari; do not demand them there.
  const chromeOnly = new Set(["sidePanel", "offscreen", "tabGroups", "readingList", "desktopCapture", "pageCapture", "tabCapture", "processes", "printerProvider", "vpnProvider", "wallpaper", "gcm", "favicon"]);
  const notChromium = config.browser === "firefox" || config.browser === "firefox-android" || config.browser === "safari" || config.browser === "ladybird";
  const suggestedAll = [...detectedApis].filter(
    (p) => !permissionSatisfied(p, declaredPermissions) && !permissionSatisfied(p, optionalPermissions) && !(notChromium && chromeOnly.has(p)),
  );
  const unusedDeclaredPermissions = declaredPermissions.filter(
    (p) => own(API_TO_PERMISSION, p) && !declaredPermissionUsed(p, detectedApis),
  );

  // Permissions that only get an info hint (see below): not counted as missing, and `--fix` leaves them out.
  const hintOnly = new Set<string>();
  for (const perm of suggestedAll) {
    const where = firstUse.get(perm);
    if (where?.soft) {
      // Host permissions already unlock tab.url for the sites they cover, so the warning is only a hint then.
      const hostPermissions = effectiveManifest.host_permissions;
      const hasHostPermissions = Array.isArray(hostPermissions) && hostPermissions.length > 0;
      if (hasHostPermissions) hintOnly.add(perm);
      findings.push({
        level: hasHostPermissions ? "info" : "warn",
        code: "MAYBE_MISSING_PERMISSION",
        file: where.file,
        message: `\`chrome.${where.call}\` at ${where.file}:${where.line} works without "${perm}", but tab.url, tab.title and tab.favIconUrl are hidden without it.`,
        fix: `If you read those fields, add "${perm}" to \`manifest.permissions\`; for one-off access on a click, "activeTab" is narrower.`,
      });
      continue;
    }
    if (uncertainApis.has(perm) && !certainApis.has(perm)) {
      // Only seen in a feature check, or in a file that could not be parsed: it may never run, so it does not stop the build.
      hintOnly.add(perm);
      findings.push({
        level: "warn",
        code: "MAYBE_MISSING_PERMISSION",
        ...(where ? { file: where.file } : {}),
        message: `${where ? `\`chrome.${where.call}\` at ${where.file}:${where.line}` : `Code references the \`${perm}\` API`} may need the "${perm}" permission; it was only checked for (or the file could not be read exactly), so it does not stop the build.`,
        fix: `If the code calls it, add "${perm}" to \`manifest.permissions\` (or to \`optional_permissions\`).`,
      });
      continue;
    }
    findings.push({
      level: "error",
      code: "MISSING_PERMISSION",
      ...(where ? { file: where.file } : {}),
      message: `${where ? `\`chrome.${where.call}\` at ${where.file}:${where.line}` : `Code references the \`${perm}\` API`} needs the "${perm}" permission, which is not in manifest.permissions; it fails at runtime without it.`,
      fix: `Add "${perm}" to \`manifest.permissions\` in extkit.config (or to \`optional_permissions\` and request it with permissions.request()), or run \`extkit audit --fix\`.`,
    });
  }
  const suggestedPermissions = suggestedAll.filter((p) => !hintOnly.has(p));
  for (const perm of unusedDeclaredPermissions) {
    findings.push({
      level: "info",
      code: "UNUSED_PERMISSION",
      message: `"${perm}" is declared in manifest.permissions, but no direct call was found (verify if used via wrapper).`,
    });
  }

  if (entrypoints.length === 0) {
    findings.push({
      level: "error",
      code: "NO_ENTRYPOINTS",
      message: `No entrypoints found in ${config.entrypointsDir}.`,
    });
  }

  for (const ep of entrypoints) {
    if (ep.kind === "content" && ep.world === "MAIN" && config.manifestVersion === 3) {
      findings.push({
        level: "warn",
        code: "MV3_WORLD_MAIN",
        file: ep.inputPath,
        message: `Content script "${ep.name}" runs in world: "MAIN" (page context); ensure no extension secrets are exposed.`,
      });
    }
  }

  const cspVal = effectiveManifest.content_security_policy;
  const cspToCheck =
    typeof cspVal === "string"
      ? cspVal
      : typeof cspVal === "object" && cspVal !== null
        ? String((cspVal as { extension_pages?: unknown }).extension_pages ?? "")
        : "";
  if (config.manifestVersion === 3 && cspToCheck.replaceAll("wasm-unsafe-eval", "").includes("unsafe-eval")) {
    findings.push({
      level: "error",
      code: "CSP_UNSAFE_EVAL",
      message: "MV3 content_security_policy must not contain 'unsafe-eval'.",
    });
  }

  {
    const contentMatches: string[] = [];
    const scripts = effectiveManifest.content_scripts;
    if (Array.isArray(scripts)) {
      for (const s of scripts as Array<{ matches?: unknown }>) {
        if (s && Array.isArray(s.matches)) for (const m of s.matches) if (typeof m === "string") contentMatches.push(m);
      }
    }
    for (const ep of entrypoints) if (ep.kind === "content" && ep.matches) contentMatches.push(...ep.matches);
    findings.push(
      ...storeRiskFindings({
        manifest: effectiveManifest,
        contentMatches,
        detectedApis,
        tabsUsedOnlyWithoutPermission: firstUse.get("tabs")?.soft === true,
        chromium: !notChromium,
      }),
    );
  }

  // Advisory hint: content-script matches not mirrored in MV3 host_permissions
  if (config.manifestVersion === 3) {
    const hostPerms = Array.isArray(config.manifest.host_permissions)
      ? config.manifest.host_permissions.filter((p): p is string => typeof p === "string")
      : [];
    const hasWildcard = hostPerms.includes("<all_urls>") || hostPerms.includes("*://*/*");
    if (!hasWildcard) {
      for (const ep of entrypoints) {
        if (ep.kind !== "content" || !ep.matches) continue;
        for (const m of ep.matches) {
          if (m !== "<all_urls>" && !hostPerms.includes(m)) {
            findings.push({
              level: "info",
              code: "CONTENT_MATCH_HOST_PERMISSION",
              message: `Content script "${ep.name}" matches "${m}" (add to host_permissions if background/UI fetches this origin).`,
            });
          }
        }
      }
    }
  }

  // Permission-escalation guard against previous release manifest.json
  const escalatedPermissions: string[] = [];
  const escalatedHostPermissions: string[] = [];
  let releaseDiff: ReleaseDiff | undefined;
  if (options.prevManifestPath) {
    const prevFile = Bun.file(options.prevManifestPath);
    if (await prevFile.exists()) {
      const prev = (await prevFile.json()) as {
        permissions?: string[];
        host_permissions?: string[];
        content_scripts?: Array<{ matches?: string[] | undefined }>;
      };
      releaseDiff = computeReleaseDiff(prev as Record<string, unknown>, effectiveManifest);
      if (releaseDiff.needsReapproval) {
        findings.push({
          level: "warn",
          code: "NEW_INSTALL_WARNING",
          message: `Users will see ${releaseDiff.warnings.added.length === 1 ? "a new install warning" : "new install warnings"} (${releaseDiff.warnings.added.join("; ")}); Chrome turns the extension off for existing users until they accept.`,
        });
      }
      if (releaseDiff.versionNotIncreased) {
        findings.push({
          level: "warn",
          code: "VERSION_NOT_INCREASED",
          message: `Version ${releaseDiff.version} is not higher than the published ${releaseDiff.previousVersion}; the store will refuse the upload.`,
        });
      }
      const prevSet = new Set([...(prev.permissions ?? []), ...(prev.host_permissions ?? [])]);
      const currHosts = Array.isArray(effectiveManifest.host_permissions)
        ? effectiveManifest.host_permissions.filter((p): p is string => typeof p === "string")
        : [];
      for (const p of declaredPermissions) {
        if (!prevSet.has(p)) {
          escalatedPermissions.push(p);
          findings.push({
            level: "warn",
            code: "PERMISSION_ESCALATION",
            message: `New permission "${p}" added since previous manifest.`,
          });
        }
      }
      for (const h of currHosts) {
        if (!prevSet.has(h)) {
          escalatedPermissions.push(h);
          escalatedHostPermissions.push(h);
          findings.push({
            level: "error",
            code: "HOST_PERMISSION_ESCALATION",
            message: `New host permission "${h}" added since previous manifest; Chrome disables the extension on update until users re-accept.`,
          });
        }
      }
      if (Array.isArray(prev.content_scripts) && Array.isArray(effectiveManifest.content_scripts)) {
        const prevMatches = new Set(
          prev.content_scripts.flatMap((cs) => (Array.isArray(cs?.matches) ? cs.matches : [])),
        );
        for (const cs of effectiveManifest.content_scripts as Array<{ matches?: string[] | undefined }>) {
          for (const m of Array.isArray(cs?.matches) ? cs.matches : []) {
            if (!prevMatches.has(m) && !prevSet.has(m)) {
              escalatedPermissions.push(m);
              escalatedHostPermissions.push(m);
              findings.push({
                level: "error",
                code: "HOST_PERMISSION_ESCALATION",
                message: `New content_scripts match "${m}" added since previous manifest.`,
              });
            }
          }
        }
      }
    }
  }

  // Cross-locale key parity check (`locales/*.json`)
  const localesDir = join(config.srcDir, "locales");
  if (existsSync(localesDir)) {
    const localeMaps = new Map<string, Set<string>>();
    const locGlob = new Bun.Glob("*.json");
    for await (const rel of locGlob.scan({ cwd: localesDir, onlyFiles: true })) {
      try {
        const data = (await Bun.file(join(localesDir, rel)).json()) as Record<string, unknown>;
        localeMaps.set(basename(rel, ".json"), new Set(Object.keys(data)));
      } catch { /* ignore */ }
    }
    if (localeMaps.size > 1) {
      const refLang = localeMaps.has("en") ? "en" : [...localeMaps.keys()].sort()[0]!;
      const refKeys = localeMaps.get(refLang)!;
      for (const [lang, keys] of localeMaps.entries()) {
        if (lang === refLang) continue;
        for (const k of refKeys) {
          if (!keys.has(k)) {
            findings.push({
              level: "warn",
              code: "LOCALE_MISSING_KEY",
              file: `locales/${lang}.json`,
              message: `Locale "${lang}" is missing key "${k}" present in "${refLang}".`,
            });
          }
        }
      }
    }
  }

  // Generated manifest schema validation if built or archive manifest.json exists
  if (builtManifest) {
    try {
      const m = builtManifest;
      if (typeof m.default_locale === "string") {
        const defPath = join(config.outDir, "_locales", m.default_locale, "messages.json");
        if (!existsSync(defPath)) {
          findings.push({
            level: "error",
            code: "MISSING_DEFAULT_LOCALE",
            file: "manifest.json",
            message: `default_locale "${m.default_locale}" declared, but _locales/${m.default_locale}/messages.json was not found.`,
          });
        }
      }

      // Safari refuses to load an extension whose manifest has no description ("Missing or empty `description`
      // manifest entry"); Chrome and Firefox load it, but the stores want one.
      if (typeof m.description !== "string" || m.description.trim() === "") {
        findings.push({
          level: config.browser === "safari" ? "error" : "warn",
          code: "MISSING_DESCRIPTION",
          file: "manifest.json",
          message:
            config.browser === "safari"
              ? `The manifest has no "description". Safari refuses to load the extension without one.`
              : `The manifest has no "description"; the stores show it as the extension's summary.`,
        });
      }

      const builtLocales = await readBuiltLocales(config.outDir);
      const manifestMsgFields: Array<[string, unknown]> = [
        ["name", m.name],
        ["description", m.description],
        ["short_name", m.short_name],
        ["action.default_title", (m.action as { default_title?: unknown } | undefined)?.default_title],
        ["browser_action.default_title", (m.browser_action as { default_title?: unknown } | undefined)?.default_title],
        ["page_action.default_title", (m.page_action as { default_title?: unknown } | undefined)?.default_title],
      ];
      const usesMsgPlaceholder = manifestMsgFields.some(
        ([, v]) => typeof v === "string" && /__MSG_[A-Za-z0-9_@]+__/.test(v),
      );
      if (usesMsgPlaceholder && typeof m.default_locale !== "string") {
        findings.push({
          level: "error",
          code: "MISSING_DEFAULT_LOCALE",
          file: "manifest.json",
          message: `Manifest uses __MSG_*__ placeholders, but "default_locale" is not set.`,
        });
      }
      if (typeof m.default_locale === "string" && builtLocales.has(m.default_locale)) {
        const defMessages = builtLocales.get(m.default_locale)!;
        for (const [field, val] of manifestMsgFields) {
          if (typeof val !== "string") continue;
          const { missingKeys } = resolveManifestMsg(val, defMessages);
          for (const key of missingKeys) {
            findings.push({
              level: "error",
              code: "MISSING_MANIFEST_MSG_KEY",
              file: `_locales/${m.default_locale}/messages.json`,
              message: `Manifest field "${field}" references __MSG_${key}__, which is missing from default locale "${m.default_locale}".`,
            });
          }
        }
      }

      // Store-specific character & media limits per locale
      const storeLimits = STORE_LIMITS[config.browser] ?? STORE_LIMITS.chrome;
      const localeCheckEntries: Array<[string, Record<string, string> | undefined]> =
        builtLocales.size > 0
          ? [...builtLocales.entries()]
          : [["default", undefined]];
      for (const [lang, msgs] of localeCheckEntries) {
        const prefix = msgs ? `[${lang}] ` : "";
        const targetFile = msgs ? `_locales/${lang}/messages.json` : "manifest.json";
        if (typeof m.name === "string") {
          const resolvedName = resolveManifestMsg(m.name, msgs).text;
          if (resolvedName.length > storeLimits.nameMax) {
            findings.push({
              level: "warn",
              code: "CWS_NAME_TOO_LONG",
              file: targetFile,
              message: `${prefix}Extension name is ${resolvedName.length} characters (${config.browser} max is ${storeLimits.nameMax}).`,
            });
          }
        }
        if (typeof m.description === "string") {
          const resolvedDesc = resolveManifestMsg(m.description, msgs).text;
          if (resolvedDesc.length > storeLimits.descriptionMax) {
            findings.push({
              level: "warn",
              code: "CWS_DESCRIPTION_TOO_LONG",
              file: targetFile,
              message: `${prefix}Extension description is ${resolvedDesc.length} characters (${config.browser} max is ${storeLimits.descriptionMax}).`,
            });
          }
        }
        if (msgs) {
          const { meta } = await readDetailedListingMetadata(config.rootDir, config.srcDir, lang);
          const listingFile = `store-listing/${lang}.md`;
          if (storeLimits.subtitleMax && meta.subtitle && meta.subtitle.length > storeLimits.subtitleMax) {
            findings.push({
              level: "warn",
              code: "STORE_SUBTITLE_TOO_LONG",
              file: listingFile,
              message: `[${lang}] Subtitle is ${meta.subtitle.length} characters (${config.browser} max is ${storeLimits.subtitleMax}).`,
            });
          }
          if (storeLimits.keywordsMax && meta.keywords && utf8Bytes(meta.keywords) > storeLimits.keywordsMax) {
            findings.push({
              level: "warn",
              code: "STORE_KEYWORDS_TOO_LONG",
              file: listingFile,
              message: `[${lang}] Keywords are ${utf8Bytes(meta.keywords)} bytes (${config.browser} max is ${storeLimits.keywordsMax} bytes; accented and non-Latin letters take more than one).`,
            });
          }
          if (storeLimits.promoTextMax && meta.promoText && meta.promoText.length > storeLimits.promoTextMax) {
            findings.push({
              level: "warn",
              code: "STORE_PROMO_TEXT_TOO_LONG",
              file: listingFile,
              message: `[${lang}] Promotional text is ${meta.promoText.length} characters (${config.browser} max is ${storeLimits.promoTextMax}).`,
            });
          }
          const screenshots = await scanLocaleScreenshots(config.rootDir, config.srcDir, lang, storeLimits);
          for (const shot of screenshots) {
            if (!shot.validSize && shot.width && shot.height) {
              const expected = storeLimits.screenshotSizes?.map(([w, h]) => `${w}x${h}`).join(" or ") ?? "";
              findings.push({
                level: "warn",
                code: "INVALID_SCREENSHOT_SIZE",
                file: `store-listing/${shot.file}`,
                message: `[${lang}] Screenshot ${shot.file} is ${shot.width}x${shot.height}; ${config.browser} requires ${expected}.`,
              });
            }
          }
        }
      }
      if (m.manifest_version === 2) {
        if (m.action) {
          findings.push({
            level: "error",
            code: "MV2_INVALID_ACTION",
            file: "manifest.json",
            message: `MV2 manifest uses "action" instead of "browser_action".`,
          });
        }
        if (m.host_permissions) {
          findings.push({
            level: "error",
            code: "MV2_INVALID_HOST_PERMISSIONS",
            file: "manifest.json",
            message: `MV2 manifest does not support "host_permissions"; put host patterns in "permissions".`,
          });
        }
      }
      if (config.browser === "safari") {
        const perms = Array.isArray(m.permissions) ? (m.permissions as unknown[]) : [];
        for (const unsupported of ["sidePanel", "declarativeNetRequestWithHostAccess", "webRequestBlocking", "identity"]) {
          if (perms.includes(unsupported)) {
            findings.push({
              level: "warn",
              code: "SAFARI_UNSUPPORTED_PERMISSION",
              file: "manifest.json",
              message: `Permission "${unsupported}" is not supported in Safari WebExtensions.`,
            });
          }
        }
        // Per Apple's "Assessing your Safari web extension's browser compatibility": file: schemes in permissions are
        // ignored, update_url is unsupported (updates go through the App Store), and externally_connectable has no ids.
        const safariHosts = [
          ...(Array.isArray(m.host_permissions) ? (m.host_permissions as unknown[]) : []),
          ...perms,
          ...(Array.isArray(m.content_scripts)
            ? (m.content_scripts as Array<{ matches?: unknown | undefined }>).flatMap((c) => (Array.isArray(c?.matches) ? c.matches : []))
            : []),
        ];
        const safariFileUrls = [...new Set(safariHosts.filter((p): p is string => typeof p === "string" && p.startsWith("file:")))];
        if (safariFileUrls.length > 0) {
          findings.push({
            level: "warn",
            code: "SAFARI_FILE_SCHEME_IGNORED",
            file: "manifest.json",
            message: `Safari ignores file: URL schemes in manifest permissions (${safariFileUrls.join(", ")}), so those patterns have no effect.`,
          });
        }
        if (typeof m.update_url === "string") {
          findings.push({
            level: "warn",
            code: "SAFARI_UPDATE_URL",
            file: "manifest.json",
            message: `"update_url" is not supported in Safari; updates are delivered through the App Store.`,
          });
        }
        const connectable = m.externally_connectable as { ids?: unknown } | undefined;
        if (Array.isArray(connectable?.ids) && connectable.ids.length > 0) {
          findings.push({
            level: "warn",
            code: "SAFARI_EXTERNALLY_CONNECTABLE_IDS",
            file: "manifest.json",
            message: `"externally_connectable.ids" is not supported in Safari (only "matches" for web pages, from Safari 15.4).`,
          });
        }
        // Safari added the offscreen API in 27.3 (December 2026); earlier versions have no such permission.
        if (perms.includes("offscreen")) {
          findings.push({
            level: "warn",
            code: "SAFARI_OFFSCREEN_MIN_VERSION",
            file: "manifest.json",
            message: `Permission "offscreen" needs Safari 27.3 or later; earlier Safari versions do not support the offscreen API.`,
          });
        }
        if ((m.browser_specific_settings as { gecko?: unknown } | undefined)?.gecko) {
          findings.push({
            level: "warn",
            code: "SAFARI_GECKO_KEY",
            file: "manifest.json",
            message: `Manifest contains Firefox "browser_specific_settings.gecko" on Safari target.`,
          });
        }
        if (
          Array.isArray(m.web_accessible_resources) &&
          m.web_accessible_resources.some(
            (entry) => entry && typeof entry === "object" && (entry as { use_dynamic_url?: boolean }).use_dynamic_url === true,
          )
        ) {
          findings.push({
            level: "warn",
            code: "SAFARI_DYNAMIC_URL_WAR",
            file: "manifest.json",
            message: `"use_dynamic_url: true" in web_accessible_resources has limited support in Safari WebKit.`,
          });
        }
      }
      if (config.browser === "firefox" || config.browser === "firefox-android") {
        const perms = Array.isArray(m.permissions) ? (m.permissions as unknown[]) : [];
        for (const unsupported of ["offscreen", "sidePanel"]) {
          if (perms.includes(unsupported)) {
            findings.push({
              level: "warn",
              code: "FIREFOX_UNSUPPORTED_PERMISSION",
              file: "manifest.json",
              message: `Permission "${unsupported}" is not supported in Firefox (use sidebar_action for sidebars).`,
            });
          }
        }
        // On Firefox, userScripts is optional-only: it belongs in optional_permissions and is requested at runtime.
        if (perms.includes("userScripts")) {
          findings.push({
            level: "warn",
            code: "FIREFOX_USERSCRIPTS_OPTIONAL",
            file: "manifest.json",
            message: `"userScripts" is an optional-only permission in Firefox: declare it in "optional_permissions" and request it with permissions.request() before calling userScripts.register() or execute().`,
          });
        }
        // addons.mozilla.org has required a data collection declaration from every new extension since 3 November 2025.
        const bss = m.browser_specific_settings as { gecko?: { data_collection_permissions?: unknown } } | undefined;
        if (bss?.gecko?.data_collection_permissions === undefined) {
          findings.push({
            level: "warn",
            code: "FIREFOX_DATA_COLLECTION",
            file: "manifest.json",
            message: `browser_specific_settings.gecko.data_collection_permissions is not set. addons.mozilla.org requires it for every new extension (since 3 November 2025) and rejects the upload without it.`,
            fix: `Add it to \`manifest.browser_specific_settings.gecko\` in extkit.config: { required: ["none"] } if the extension collects no data, otherwise list the categories (for example "browsingActivity"). It needs Firefox 140 or later.`,
          });
        }
        // Firefox 153 split file:// access into its own permission, off by default even for installed extensions.
        const contentMatches = Array.isArray(m.content_scripts)
          ? (m.content_scripts as Array<{ matches?: unknown | undefined }>).flatMap((c) => (Array.isArray(c?.matches) ? c.matches : []))
          : [];
        const hostPatterns = [
          ...(Array.isArray(m.host_permissions) ? (m.host_permissions as unknown[]) : []),
          ...perms,
          ...contentMatches,
        ];
        const fileUrls = [...new Set(hostPatterns.filter((p): p is string => typeof p === "string" && p.startsWith("file:")))];
        if (fileUrls.length > 0) {
          findings.push({
            level: "warn",
            code: "FIREFOX_FILE_ACCESS",
            file: "manifest.json",
            message: `Patterns ${fileUrls.join(", ")} need file:// access, which Firefox 153+ treats as a separate permission the user must enable (about:addons, Permissions and data). Detect it with extension.isAllowedFileSchemeAccess() and point users to your options page.`,
          });
        }
        // Firefox does not support a port in a match pattern (bugs 1362809, 1468162): "http://localhost:3000/*" never
        // matches there. "http://localhost/*" matches every port.
        const portPatterns = [
          ...new Set(hostPatterns.filter((p): p is string => typeof p === "string" && /^[^:/]+:\/\/[^/]*:\d+(\/|$)/.test(p))),
        ];
        if (portPatterns.length > 0) {
          findings.push({
            level: "warn",
            code: "FIREFOX_MATCH_PATTERN_PORT",
            file: "manifest.json",
            message: `Firefox does not support a port in match patterns, so ${portPatterns.join(", ")} will not match there (Chrome does match the port). Drop the port, for example "http://localhost/*", which matches any port.`,
          });
        }
      }
      if (Array.isArray(m.web_accessible_resources) && m.web_accessible_resources.length > 0) {
        const first = m.web_accessible_resources[0];
        if (m.manifest_version === 2 && typeof first !== "string") {
          findings.push({
            level: "error",
            code: "INVALID_WAR_SHAPE",
            file: "manifest.json",
            message: `MV2 web_accessible_resources entries must be strings.`,
          });
        } else if (m.manifest_version === 3 && (typeof first !== "object" || first === null)) {
          findings.push({
            level: "error",
            code: "INVALID_WAR_SHAPE",
            file: "manifest.json",
            message: `MV3 web_accessible_resources entries must be { resources, matches } objects.`,
          });
        }
      }
      if (m.manifest_version === 3 && Array.isArray(m.web_accessible_resources)) {
        for (const item of m.web_accessible_resources as Array<{ resources?: unknown; matches?: unknown | undefined }>) {
          if (!item || typeof item !== "object") continue;
          const matches = Array.isArray(item.matches) ? (item.matches as unknown[]) : [];
          const resources = Array.isArray(item.resources) ? (item.resources as unknown[]) : [];
          const everySite = matches.some((x) => x === "<all_urls>" || x === "*://*/*");
          const code = resources.filter((r): r is string => typeof r === "string" && /\.(m?js|html?)$/i.test(r));
          if (everySite && code.length > 0) {
            findings.push({
              level: "warn",
              code: "WAR_CODE_ALL_URLS",
              file: "manifest.json",
              message: `web_accessible_resources exposes ${code.join(", ")} to every website. Restrict "matches" to the sites that need it (config: unlistedMatches).`,
            });
          }
        }
      }
      if (m.commands && typeof m.commands === "object" && !Array.isArray(m.commands)) {
        const VALID_MODIFIERS = new Set(["Ctrl", "Command", "MacCtrl", "Alt", "Search", "Shift"]);
        const PRIMARY_MODIFIERS = new Set(["Ctrl", "Command", "MacCtrl", "Alt", "Search"]);
        const RESERVED_COMBOS = new Set(["Ctrl+W", "Ctrl+T", "Ctrl+N", "Ctrl+Q", "Command+W", "Command+T", "Command+N", "Command+Q"]);
        const VALID_KEYS = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Comma|Period|Home|End|PageUp|PageDown|Space|Insert|Delete|Up|Down|Left|Right|MediaNextTrack|MediaPlayPause|MediaPrevTrack|MediaStop)$/;
        let shortcutCount = 0;
        for (const [cmdName, cmdDef] of Object.entries(m.commands as Record<string, { suggested_key?: unknown } | undefined>)) {
          const sk = cmdDef?.suggested_key;
          if (!sk) continue;
          shortcutCount++;
          const entries: Array<[string, unknown]> =
            typeof sk === "string" ? [["default", sk]] : typeof sk === "object" ? Object.entries(sk) : [];
          for (const [platform, combo] of entries) {
            if (typeof combo !== "string") continue;
            const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
            const key = parts[parts.length - 1] ?? "";
            const mods = parts.slice(0, -1);
            const hasPrimary = mods.some((mod) => PRIMARY_MODIFIERS.has(mod));
            const allModsValid = mods.every((mod) => VALID_MODIFIERS.has(mod));
            if (parts.length < 2 || !hasPrimary || !allModsValid || !VALID_KEYS.test(key)) {
              findings.push({
                level: "error",
                code: "INVALID_COMMAND_SHORTCUT",
                file: "manifest.json",
                message: `Command "${cmdName}" (${platform}) has invalid shortcut "${combo}".`,
              });
            } else if (RESERVED_COMBOS.has(combo) || (mods.includes("Ctrl") && mods.includes("Alt"))) {
              findings.push({
                level: "warn",
                code: "RESERVED_COMMAND_SHORTCUT",
                file: "manifest.json",
                message: `Command "${cmdName}" (${platform}) uses reserved or discouraged shortcut "${combo}".`,
              });
            }
          }
        }
        if (shortcutCount > 4) {
          findings.push({
            level: "warn",
            code: "COMMANDS_TOO_MANY_SHORTCUTS",
            file: "manifest.json",
            message: `Manifest declares ${shortcutCount} command shortcuts; Chrome only auto-assigns up to 4.`,
          });
        }
      }
      if (m.externally_connectable !== undefined) {
        const ec = m.externally_connectable as { matches?: unknown | undefined; ids?: unknown };
        if (typeof ec !== "object" || ec === null || Array.isArray(ec)) {
          findings.push({
            level: "error",
            code: "INVALID_EXTERNALLY_CONNECTABLE",
            file: "manifest.json",
            message: `\`externally_connectable\` must be an object with \`matches\` and/or \`ids\`.`,
          });
        } else {
          if (ec.matches !== undefined && (!Array.isArray(ec.matches) || !ec.matches.every((x) => typeof x === "string"))) {
            findings.push({
              level: "error",
              code: "INVALID_EXTERNALLY_CONNECTABLE",
              file: "manifest.json",
              message: `\`externally_connectable.matches\` must be an array of URL match patterns.`,
            });
          }
          if (ec.ids !== undefined && (!Array.isArray(ec.ids) || !ec.ids.every((x) => typeof x === "string"))) {
            findings.push({
              level: "error",
              code: "INVALID_EXTERNALLY_CONNECTABLE",
              file: "manifest.json",
              message: `\`externally_connectable.ids\` must be an array of extension ID strings.`,
            });
          }
        }
      }
      if (m.oauth2 !== undefined) {
        const oa = m.oauth2 as { client_id?: unknown; scopes?: unknown };
        if (typeof oa !== "object" || oa === null || typeof oa.client_id !== "string" || !oa.client_id.trim()) {
          findings.push({
            level: "error",
            code: "INVALID_OAUTH2",
            file: "manifest.json",
            message: `\`oauth2\` requires a non-empty string \`client_id\`.`,
          });
        }
        if (oa && typeof oa === "object" && oa.scopes !== undefined && (!Array.isArray(oa.scopes) || !oa.scopes.every((s) => typeof s === "string"))) {
          findings.push({
            level: "error",
            code: "INVALID_OAUTH2",
            file: "manifest.json",
            message: `\`oauth2.scopes\` must be an array of scope strings.`,
          });
        }
      }
    } catch { /* ignore */ }
  }

  let finalFindings = findings;
  if (options.baselinePath && existsSync(options.baselinePath)) {
    try {
      const base = (await Bun.file(options.baselinePath).json()) as { findings?: AuditFinding[] };
      const known = new Set(
        (base.findings ?? []).map((f) => `${f.code}::${f.file ?? ""}::${f.message}`),
      );
      finalFindings = findings.filter(
        (f) => f.level === "error" || !known.has(`${f.code}::${f.file ?? ""}::${f.message}`),
      );
    } catch { /* ignore */ }
  }

  let appliedFixes: string[] | undefined;
  if (options.fix && suggestedPermissions.length > 0) {
    appliedFixes = [];
    const cfgCandidates = [
      "extkit.config.ts",
      "extkit.config.mts",
      "extkit.config.js",
      "extkit.config.mjs",
      "extkit.config.json",
    ];
    const activeCfgName = cfgCandidates.find((f) => existsSync(join(config.rootDir, f)));
    const activeCfgPath = activeCfgName ? join(config.rootDir, activeCfgName) : undefined;
    if (activeCfgName === "extkit.config.json" && activeCfgPath) {
      try {
        const parsed = (await Bun.file(activeCfgPath).json()) as { manifest?: Record<string, unknown> };
        const mf = (parsed.manifest ??= {});
        const cur = Array.isArray(mf.permissions) ? (mf.permissions as string[]) : [];
        const merged = [...new Set([...cur, ...suggestedPermissions])];
        mf.permissions = merged;
        await Bun.write(activeCfgPath, JSON.stringify(parsed, null, 2) + "\n");
        appliedFixes.push(...suggestedPermissions);
      } catch { /* ignore */ }
    } else if (activeCfgPath && activeCfgName) {
      const src = await Bun.file(activeCfgPath).text();
      const updated = addManifestPermissions(src, suggestedPermissions);
      if (updated !== undefined) {
        await Bun.write(activeCfgPath, updated);
        appliedFixes.push(...suggestedPermissions);
      } else {
        findings.push({
          level: "info",
          code: "AUDIT_FIX_MANUAL",
          file: activeCfgName,
          message: `Could not auto-patch dynamic/missing permissions array; add ${JSON.stringify(suggestedPermissions)} manually.`,
        });
      }
    }
  }

  let removedPermissions: string[] | undefined;
  if (options.shrink) {
    const removable = unusedDeclaredPermissions.filter((p) => !(usesStorageWrapper && p === "storage"));
    if (removable.length === 0) {
      finalFindings.push({ level: "info", code: "SHRINK_NOTHING", message: "No declared permission looks unused, so there is nothing to remove." });
    } else if (!options.fix) {
      finalFindings.push({
        level: "info",
        code: "SHRINK_PREVIEW",
        message: `Would remove from manifest.permissions: ${removable.map((p) => `"${p}"`).join(", ")}. Nothing was changed.`,
        fix: "Check that none is used through a wrapper library the scan cannot see, then run `extkit audit --fix --shrink`.",
      });
    } else if (await removePermissionsFromConfig(config.rootDir, new Set(removable))) {
      removedPermissions = removable;
    } else {
      finalFindings.push({
        level: "info",
        code: "AUDIT_FIX_MANUAL",
        message: `Could not edit the permissions in the config (it has comments or no static array); remove ${JSON.stringify(removable)} by hand.`,
      });
    }
  }

  // A permission `--fix` just wrote to the config is no longer missing, so its error would report a problem that is solved
  // (and make the command exit 1 right after it fixed everything).
  if (appliedFixes && appliedFixes.length > 0) {
    const applied = new Set(appliedFixes);
    finalFindings = finalFindings.filter(
      (f) => !(f.code === "MISSING_PERMISSION" && [...applied].some((p) => f.message.includes(`needs the "${p}" permission`))),
    );
  }

  // WebMCP static security & schema audit for `defineAgentTool(...)` calls.
  try {
    const webMcpTools = await inspectAgentToolRecords(config.srcDir);
    if (webMcpTools.length > 0) {
      findings.push(...auditWebMcpTools(webMcpTools));
    }
  } catch {
    // Non-fatal: source scan issues are already reported above.
  }

  return {
    ok: !finalFindings.some((f) => f.level === "error" || (options.strict && f.level === "warn")),
    detectedApis: [...detectedApis].sort(),
    declaredPermissions,
    ...(releaseDiff ? { releaseDiff } : {}),
    suggestedPermissions: suggestedPermissions.sort(),
    unusedDeclaredPermissions: unusedDeclaredPermissions.sort(),
    escalatedPermissions: escalatedPermissions.sort(),
    escalatedHostPermissions: escalatedHostPermissions.sort(),
    ...(appliedFixes && appliedFixes.length > 0 ? { appliedFixes: appliedFixes.sort() } : {}),
    ...(removedPermissions ? { removedPermissions: removedPermissions.sort() } : {}),
    findings: finalFindings,
  };
}

/**
 * Generates Chrome Web Store / Firefox AMO reviewer justification notes
 * from an audit report and permission provenance map.
 */
export function generateReviewerNotes(
  report: AuditReport,
  permissionReasons: Record<string, string[]> = {},
): string {
  const lines: string[] = ["# Store Reviewer Notes", ""];
  lines.push("## Declared Permissions");
  if (report.declaredPermissions.length === 0) {
    lines.push("- None");
  } else {
    for (const perm of report.declaredPermissions) {
      const reasons = permissionReasons[perm]?.join("; ") || "Declared in manifest/config";
      const escalated = report.escalatedPermissions.includes(perm) ? " **(NEW)**" : "";
      lines.push(`- \`${perm}\`${escalated}: ${reasons}`);
    }
  }
  if (report.escalatedHostPermissions.length > 0) {
    lines.push("", "## New Host Permissions");
    for (const host of report.escalatedHostPermissions) {
      lines.push(`- \`${host}\``);
    }
  }
  const policyWarnings = report.findings.filter((f) => f.level === "error" || f.level === "warn");
  lines.push("", "## Policy & Security Summary");
  if (policyWarnings.length === 0) {
    lines.push("- No blocking store policy issues detected.");
  } else {
    for (const f of policyWarnings) {
      lines.push(`- [${f.level.toUpperCase()}] \`${f.code}\`: ${f.message}`);
    }
  }
  return lines.join("\n") + "\n";
}

const strippedCache = new Map<string, string>();
const STRIPPED_CACHE_LIMIT = 4000;

/**
 * The source with comments and string contents blanked, for the pattern scans. A dev session audits the whole source
 * folder on every save, and almost every file is the same as last time, so the result is kept by content.
 */
export function withoutCommentsAndStrings(code: string): string {
  const key = `${code.length}\0${Bun.hash(code)}`;
  const hit = strippedCache.get(key);
  if (hit !== undefined) return hit;
  const result = code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ")
    // One alternative per quote, so each character is tested once (a single pattern with a lookahead per character is several times slower).
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, " ");
  if (strippedCache.size >= STRIPPED_CACHE_LIMIT) strippedCache.delete(strippedCache.keys().next().value as string);
  strippedCache.set(key, result);
  return result;
}
