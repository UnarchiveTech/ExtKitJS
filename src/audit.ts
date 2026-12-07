import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { readBuiltLocales, resolveManifestMsg } from "./assets";
import { loadConfig, type LoadConfigOverrides } from "./config";
import { discoverEntrypoints } from "./entrypoints";
import { STORE_LIMITS, readDetailedListingMetadata, scanLocaleScreenshots } from "./listing";
import { readZipEntry } from "./pack";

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
};

export interface AuditFinding {
  level: "error" | "warn" | "info";
  code: string;
  message: string;
  file?: string;
}

export interface AuditOptions extends LoadConfigOverrides {
  prevManifestPath?: string;
  archivePath?: string;
  manifestPath?: string;
  strict?: boolean;
  baselinePath?: string;
  fix?: boolean;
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
  findings: AuditFinding[];
}

export async function auditExtension(
  rootDir = process.cwd(),
  options: AuditOptions = {},
): Promise<AuditReport> {
  const config = await loadConfig(rootDir, options);
  const entrypoints = await discoverEntrypoints(config.entrypointsDir);
  const findings: AuditFinding[] = [];
  const detectedApis = new Set<string>();

  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs}");
  for await (const rel of glob.scan({ cwd: config.srcDir, onlyFiles: true })) {
    if (
      rel.startsWith("dist/") ||
      rel.startsWith("dist\\") ||
      rel.includes("node_modules") ||
      rel.includes(".extkit")
    ) {
      continue;
    }

    const fullPath = join(config.srcDir, rel);
    const code = await Bun.file(fullPath).text();
    const codeForScan = code
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/.*$/gm, " ")
      .replace(/(["'`])(?:\\.|(?!\1)[\s\S])*\1/g, " ");

    for (const match of codeForScan.matchAll(/\b(?:chrome|browser)\.([a-zA-Z0-9_]+)(?:\.([a-zA-Z0-9_]+))?\b/g)) {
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
          detectedApis.add("tabs");
        }
      } else if (api && API_TO_PERMISSION[api]) {
        detectedApis.add(API_TO_PERMISSION[api]);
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
    for (const bMatch of code.matchAll(/\b(?:chrome|browser)\s*\[\s*["'`]([a-zA-Z0-9_]+)["'`]\s*\]/g)) {
      const api = bMatch[1];
      if (api && API_TO_PERMISSION[api]) {
        detectedApis.add(API_TO_PERMISSION[api]);
      }
    }
    for (const dMatch of codeForScan.matchAll(/\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:globalThis\.)?(?:chrome|browser)\b/g)) {
      for (const part of dMatch[1]!.split(",")) {
        const key = part.trim().split(/[:=\s]/)[0]?.trim();
        if (key && API_TO_PERMISSION[key]) {
          detectedApis.add(API_TO_PERMISSION[key]);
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

    if (/\bensureOffscreenDocument\s*\(/.test(codeForScan) || /\[\s*["'`]offscreen["'`]\s*\]/.test(code)) {
      detectedApis.add("offscreen");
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
    detectedApis.add("sidePanel");
  }

  const suggestedPermissions = [...detectedApis].filter((p) => !declaredPermissions.includes(p));
  const unusedDeclaredPermissions = declaredPermissions.filter(
    (p) => API_TO_PERMISSION[p] && !detectedApis.has(p),
  );

  for (const perm of suggestedPermissions) {
    findings.push({
      level: "warn",
      code: "MISSING_PERMISSION",
      message: `Code references \`${perm}\` API, but "${perm}" is not in manifest.permissions.`,
    });
  }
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
  if (options.prevManifestPath) {
    const prevFile = Bun.file(options.prevManifestPath);
    if (await prevFile.exists()) {
      const prev = (await prevFile.json()) as {
        permissions?: string[];
        host_permissions?: string[];
        content_scripts?: Array<{ matches?: string[] }>;
      };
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
        for (const cs of effectiveManifest.content_scripts as Array<{ matches?: string[] }>) {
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
      } catch {}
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
          if (storeLimits.keywordsMax && meta.keywords && meta.keywords.length > storeLimits.keywordsMax) {
            findings.push({
              level: "warn",
              code: "STORE_KEYWORDS_TOO_LONG",
              file: listingFile,
              message: `[${lang}] Keywords are ${meta.keywords.length} characters (${config.browser} max is ${storeLimits.keywordsMax}).`,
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
        for (const unsupported of ["offscreen", "sidePanel", "declarativeNetRequestWithHostAccess"]) {
          if (perms.includes(unsupported)) {
            findings.push({
              level: "warn",
              code: "SAFARI_UNSUPPORTED_PERMISSION",
              file: "manifest.json",
              message: `Permission "${unsupported}" is not supported in Safari WebExtensions.`,
            });
          }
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
      if (m.commands && typeof m.commands === "object" && !Array.isArray(m.commands)) {
        const VALID_MODIFIERS = new Set(["Ctrl", "Command", "MacCtrl", "Alt", "Search", "Shift"]);
        const PRIMARY_MODIFIERS = new Set(["Ctrl", "Command", "MacCtrl", "Alt", "Search"]);
        const RESERVED_COMBOS = new Set(["Ctrl+W", "Ctrl+T", "Ctrl+N", "Ctrl+Q", "Command+W", "Command+T", "Command+N", "Command+Q"]);
        const VALID_KEYS = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Comma|Period|Home|End|PageUp|PageDown|Space|Insert|Delete|Up|Down|Left|Right|MediaNextTrack|MediaPlayPause|MediaPrevTrack|MediaStop)$/;
        let shortcutCount = 0;
        for (const [cmdName, cmdDef] of Object.entries(m.commands as Record<string, any>)) {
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
        const ec = m.externally_connectable as { matches?: unknown; ids?: unknown };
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
    } catch {}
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
    } catch {}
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
        const parsed = (await Bun.file(activeCfgPath).json()) as Record<string, any>;
        const mf = (parsed.manifest ??= {});
        const cur = Array.isArray(mf.permissions) ? (mf.permissions as string[]) : [];
        const merged = [...new Set([...cur, ...suggestedPermissions])];
        mf.permissions = merged;
        await Bun.write(activeCfgPath, JSON.stringify(parsed, null, 2) + "\n");
        appliedFixes.push(...suggestedPermissions);
      } catch {}
    } else if (activeCfgPath && activeCfgName) {
      const src = await Bun.file(activeCfgPath).text();
      const manifestPermRe = /(\bmanifest\s*:\s*\{[\s\S]*?\bpermissions\s*:\s*\[)([^\]]*)(\])/;
      if (manifestPermRe.test(src)) {
        const updated = src.replace(manifestPermRe, (_m, open, inner, close) => {
          const existing = inner.trim();
          const additions = suggestedPermissions.map((p) => JSON.stringify(p)).join(", ");
          const nextInner = existing ? `${existing.replace(/,\s*$/, "")}, ${additions}` : additions;
          return `${open}${nextInner}${close}`;
        });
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

  return {
    ok: !finalFindings.some((f) => f.level === "error" || (options.strict && f.level === "warn")),
    detectedApis: [...detectedApis].sort(),
    declaredPermissions,
    suggestedPermissions: suggestedPermissions.sort(),
    unusedDeclaredPermissions: unusedDeclaredPermissions.sort(),
    escalatedPermissions: escalatedPermissions.sort(),
    escalatedHostPermissions: escalatedHostPermissions.sort(),
    ...(appliedFixes && appliedFixes.length > 0 ? { appliedFixes: appliedFixes.sort() } : {}),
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
