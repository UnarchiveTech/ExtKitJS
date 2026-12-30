import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { readBuiltLocales, resolveManifestMsg } from "../build/assets";
import { auditExtension } from "../quality";
import { buildExtension } from "../build";
import { loadConfig, type LoadConfigOverrides } from "../config";
import {
  checkPrivacyDrift,
  collectPrivacyEvidence,
  formatPermissionEvidence,
  type PrivacyDriftReport,
} from "./privacy-evidence";
import type { BrowserTarget } from "../types";

const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  storage: "Persist user preferences and extension state locally or across synced browser profiles.",
  tabs: "Inspect or navigate open browser tabs required by user-initiated extension actions.",
  activeTab: "Access the currently active tab only when the user explicitly invokes the extension.",
  scripting: "Inject scripts or styles into matching pages on demand.",
  sidePanel: "Display the extension UI inside the browser side panel.",
  offscreen: "Run DOM/audio/clipboard work in a hidden offscreen document for MV3 compliance.",
  declarativeNetRequest: "Apply declarative network request rules without intercepting page traffic in JS.",
  declarativeNetRequestWithHostAccess: "Apply declarative network rules scoped to granted host origins.",
  userScripts: "Register and execute user-provided scripts safely in isolated user-script worlds.",
  cookies: "Read or update cookies for authenticated user workflows on permitted domains.",
  alarms: "Schedule periodic background tasks in MV3 service workers.",
  notifications: "Show desktop notifications for background events requested by the user.",
  contextMenus: "Add right-click context menu actions.",
  nativeMessaging: "Communicate with a companion local native messaging host application.",
};

export interface StoreLimits {
  nameMax: number;
  descriptionMax: number;
  subtitleMax?: number;
  keywordsMax?: number;
  promoTextMax?: number;
  screenshotSizes?: Array<[number, number]>;
}

/**
 * The text limits of each store, with where each number comes from (read on 2026-12-27). Counts are characters (UTF-16 code units),
 * except `keywordsMax`, which Apple gives in bytes.
 * - Chrome: name 75 and description 132 are in Chrome's manifest reference ("maximum of 75 characters", "no more than 132"); the store
 *   summary is 132 too (Chrome Web Store "best listing" page). The store states no limit for the title or the long description.
 * - Edge: Microsoft's pages state no limit for the name or the short description and send the reader to the Chrome manifest reference
 *   (so description 132). The name is 45 on MDN's manifest `name` page ("the Microsoft Edge Addons store accepts a maximum of 45").
 * - Opera: states no limits (name "short", summary "one sentence"). Opera installs Chrome-format extensions, so Chrome's are used.
 * - Firefox: MDN says "addons.mozilla.org accepts a maximum of 45 characters" (as of February 2024; page modified October 2026). Firefox 136
 *   itself raised its local limit to 75 (bug 1939087) and AMO planned to follow, which is not confirmed, so 45 is used. AMO's summary is 250.
 * - Safari: App Store Connect help gives app name 30, subtitle 30, promotional text 170, description 4000 and keywords 100 bytes.
 */
export const STORE_LIMITS: Record<BrowserTarget, StoreLimits> = {
  chrome: { nameMax: 75, descriptionMax: 132, screenshotSizes: [[1280, 800], [640, 400]] },
  edge: { nameMax: 45, descriptionMax: 132, screenshotSizes: [[1280, 800], [640, 400]] },
  opera: { nameMax: 75, descriptionMax: 132, screenshotSizes: [[1280, 800], [640, 400]] },
  firefox: { nameMax: 45, descriptionMax: 250 },
  "firefox-android": { nameMax: 45, descriptionMax: 250 },
  // Ladybird has no extension store; these are the Firefox limits, so a listing written for it is also valid for AMO.
  ladybird: { nameMax: 45, descriptionMax: 250 },
  safari: { nameMax: 30, descriptionMax: 4000, subtitleMax: 30, keywordsMax: 100, promoTextMax: 170 },
};

/** The size of a text in UTF-8 bytes, which is how Apple counts keywords. */
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

export interface StoreListingOptions extends LoadConfigOverrides {
  write?: boolean;
  outFile?: string;
  jsonOutFile?: string;
}

export interface StoreListingFrontmatter {
  subtitle?: string;
  keywords?: string;
  promoText?: string;
  videoUrl?: string;
}

export interface LocaleScreenshot {
  file: string;
  width?: number;
  height?: number;
  validSize: boolean;
}

export interface LocalizedStoreListing {
  locale: string;
  isDefault: boolean;
  name: string;
  description: string;
  detailedDescription?: string;
  subtitle?: string;
  keywords?: string;
  promoText?: string;
  videoUrl?: string;
  screenshots?: LocaleScreenshot[];
  nameTooLong: boolean;
  descriptionTooLong: boolean;
  limitWarnings: string[];
}

export interface StoreListingResult {
  name: string;
  version: string;
  description: string;
  defaultLocale?: string | undefined;
  locales: LocalizedStoreListing[];
  browser: string;
  manifestVersion: 2 | 3;
  permissions: Array<{ permission: string; justification: string }>;
  hostPermissions: string[];
  externalOrigins?: string[];
  privacyDrift?: PrivacyDriftReport;
  icons: Record<string, string>;
  auditOk: boolean;
  markdown: string;
  outPath?: string | undefined;
  jsonOutPath?: string | undefined;
}

export function parseListingFrontmatter(raw: string): {
  meta: StoreListingFrontmatter;
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: raw.trim() };
  }
  const meta: StoreListingFrontmatter = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/);
    if (!kv) continue;
    const key = kv[1]!;
    const val = kv[2]!.replace(/^(['"])(.*)\1$/, "$2").trim();
    if (!val) continue;
    if (key === "subtitle" || key === "keywords" || key === "promoText" || key === "videoUrl") {
      meta[key] = val;
    }
  }
  return { meta, body: match[2]!.trim() };
}

export async function readImageDimensions(
  filePath: string,
): Promise<{ width: number; height: number } | undefined> {
  try {
    const buf = new Uint8Array(await Bun.file(filePath).slice(0, 65536).arrayBuffer());
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    // PNG: 8-byte signature + IHDR chunk (width at 16, height at 20)
    if (buf.length >= 24 && view.getUint32(0, false) === 0x89504e47) {
      return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
    }
    // WebP: RIFF....WEBP
    if (
      buf.length >= 30 &&
      view.getUint32(0, false) === 0x52494646 &&
      view.getUint32(8, false) === 0x57454250
    ) {
      const chunk = String.fromCharCode(buf[12]!, buf[13]!, buf[14]!, buf[15]!);
      if (chunk === "VP8X" && buf.length >= 30) {
        const w = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
        const h = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
        return { width: w, height: h };
      }
      if (chunk === "VP8L" && buf.length >= 25) {
        const bits = view.getUint32(21, true);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (chunk === "VP8 " && buf.length >= 30) {
        return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
      }
    }
    // JPEG: scan SOF0..SOF3 markers
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1]!;
        if (marker >= 0xc0 && marker <= 0xc3) {
          return {
            height: view.getUint16(offset + 5, false),
            width: view.getUint16(offset + 7, false),
          };
        }
        const segLen = view.getUint16(offset + 2, false);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch { /* ignore */ }
  return undefined;
}

export async function scanLocaleScreenshots(
  rootDir: string,
  srcDir: string,
  locale: string,
  limits: StoreLimits,
): Promise<LocaleScreenshot[]> {
  const dirs = [
    join(rootDir, "store-listing", locale),
    ...(srcDir !== rootDir ? [join(srcDir, "store-listing", locale)] : []),
    join(rootDir, "public", "store", locale),
    ...(srcDir !== rootDir ? [join(srcDir, "public", "store", locale)] : []),
  ];
  const screenshots: LocaleScreenshot[] = [];
  const glob = new Bun.Glob("*.{png,jpg,jpeg,webp}");
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for await (const rel of glob.scan({ cwd: dir, onlyFiles: true })) {
      const fullPath = join(dir, rel);
      const dims = await readImageDimensions(fullPath);
      const validSize =
        !limits.screenshotSizes || !dims
          ? true
          : limits.screenshotSizes.some(([w, h]) => w === dims.width && h === dims.height);
      screenshots.push({
        file: `${locale}/${rel}`,
        ...(dims ? { width: dims.width, height: dims.height } : {}),
        validSize,
      });
    }
  }
  return screenshots;
}

export async function readDetailedListingMetadata(
  rootDir: string,
  srcDir: string,
  locale: string,
): Promise<{ meta: StoreListingFrontmatter; body?: string | undefined }> {
  const candidates = [
    join(rootDir, "store-listing", `${locale}.md`),
    ...(srcDir !== rootDir ? [join(srcDir, "store-listing", `${locale}.md`)] : []),
    join(srcDir, "locales", `${locale}.md`),
    ...(srcDir !== rootDir ? [join(rootDir, "locales", `${locale}.md`)] : []),
  ];
  for (const file of candidates) {
    if (existsSync(file)) {
      const content = (await Bun.file(file).text()).trim();
      if (content) {
        const parsed = parseListingFrontmatter(content);
        return {
          meta: parsed.meta,
          ...(parsed.body ? { body: parsed.body } : {}),
        };
      }
    }
  }
  return { meta: {} };
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function getStoreLocalizationNote(browser: BrowserTarget, localeCount: number): string {
  switch (browser) {
    case "edge":
      return `> **Microsoft Edge Partner Center (Step 7):** Add/manage languages in the Store Listings table, enter per-language descriptions, search terms/keywords, YouTube links, and media assets (assets can be duplicated across languages).`;
    case "firefox":
    case "firefox-android":
      return `> **Firefox AMO (Make it local):** \`_locales/\` (${localeCount} locale(s)) localizes the extension UI/manifest. In AMO Developer Hub you can also localize your add-on name, summary, and description for any language, even beyond \`_locales/\`.`;
    case "ladybird":
      return `> **Ladybird:** There is no extension store yet. Share the \`.zip\` or \`.xpi\`; people install it from Extensions in the Ladybird menu.`;
    case "safari":
      return `> **App Store Connect (Localize app information):** Set a Primary Language as fallback and add localizations for app name, subtitle, promotional text, description, and keywords in App Store Connect (or via the App Store Connect API).`;
    default:
      return `> **Chrome Web Store Dashboard:** All ${localeCount} locale(s) above are unlocked by \`_locales/\` in the uploaded \`.zip\`. Enter per-locale detailed descriptions and upload localized screenshots/promo videos in the CWS Developer Dashboard (small and marquee promo tiles are global).`;
  }
}

/**
 * Generates a Chrome Web Store / Firefox AMO submission summary and permission-justification
 * table from the built `manifest.json` and `auditExtension()` report.
 */
export async function generateStoreListing(
  rootDir = process.cwd(),
  options: StoreListingOptions = {},
): Promise<StoreListingResult> {
  const cfg = await loadConfig(rootDir, options);
  const manifestPath = join(cfg.outDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    await buildExtension(rootDir, options);
  }

  const manifest = (await Bun.file(manifestPath).json()) as {
    name?: string | undefined;
    version?: string | undefined;
    description?: string | undefined;
    default_locale?: string;
    manifest_version?: 2 | 3;
    permissions?: string[];
    host_permissions?: string[];
    icons?: Record<string, string> | undefined;
  };
  const audit = await auditExtension(rootDir, options);
  const builtLocales = await readBuiltLocales(cfg.outDir);
  const limits = STORE_LIMITS[cfg.browser] ?? STORE_LIMITS.chrome;

  const defaultLocale =
    manifest.default_locale ??
    (builtLocales.has("en") ? "en" : builtLocales.keys().next().value);
  const defaultMessages = defaultLocale ? builtLocales.get(defaultLocale) : undefined;

  const rawName = manifest.name ?? "Extension";
  const rawDescription = manifest.description ?? "";
  const name = resolveManifestMsg(rawName, defaultMessages).text;
  const version = manifest.version ?? "0.1.0";
  const description = resolveManifestMsg(rawDescription, defaultMessages).text;
  const mv = (manifest.manifest_version ?? cfg.manifestVersion) as 2 | 3;

  const orderedLocaleCodes = [...builtLocales.keys()].sort((a, b) => {
    if (a === defaultLocale) return -1;
    if (b === defaultLocale) return 1;
    return a.localeCompare(b);
  });

  const locales: LocalizedStoreListing[] = [];
  for (const locale of orderedLocaleCodes) {
    const msgs = builtLocales.get(locale)!;
    const locName = resolveManifestMsg(rawName, msgs).text;
    const locDesc = resolveManifestMsg(rawDescription, msgs).text;
    const { meta, body } = await readDetailedListingMetadata(cfg.rootDir, cfg.srcDir, locale);
    const screenshots = await scanLocaleScreenshots(cfg.rootDir, cfg.srcDir, locale, limits);

    const nameTooLong = locName.length > limits.nameMax;
    const descriptionTooLong = locDesc.length > limits.descriptionMax;
    const limitWarnings: string[] = [];
    if (nameTooLong) limitWarnings.push(`name ${locName.length}/${limits.nameMax}`);
    if (descriptionTooLong) limitWarnings.push(`description ${locDesc.length}/${limits.descriptionMax}`);
    if (limits.subtitleMax && meta.subtitle && meta.subtitle.length > limits.subtitleMax) {
      limitWarnings.push(`subtitle ${meta.subtitle.length}/${limits.subtitleMax}`);
    }
    if (limits.keywordsMax && meta.keywords && utf8Bytes(meta.keywords) > limits.keywordsMax) {
      limitWarnings.push(`keywords ${utf8Bytes(meta.keywords)}/${limits.keywordsMax} bytes`);
    }
    if (limits.promoTextMax && meta.promoText && meta.promoText.length > limits.promoTextMax) {
      limitWarnings.push(`promoText ${meta.promoText.length}/${limits.promoTextMax}`);
    }
    for (const s of screenshots) {
      if (!s.validSize && s.width && s.height) {
        limitWarnings.push(`screenshot ${s.file} (${s.width}x${s.height})`);
      }
    }

    locales.push({
      locale,
      isDefault: locale === defaultLocale,
      name: locName,
      description: locDesc,
      ...(body ? { detailedDescription: body } : {}),
      ...(meta.subtitle ? { subtitle: meta.subtitle } : {}),
      ...(meta.keywords ? { keywords: meta.keywords } : {}),
      ...(meta.promoText ? { promoText: meta.promoText } : {}),
      ...(meta.videoUrl ? { videoUrl: meta.videoUrl } : {}),
      ...(screenshots.length > 0 ? { screenshots } : {}),
      nameTooLong,
      descriptionTooLong,
      limitWarnings,
    });
  }

  const evidence = await collectPrivacyEvidence(cfg.srcDir);
  const privacyDrift = checkPrivacyDrift(manifest as Record<string, unknown>, evidence);

  const perms = (manifest.permissions ?? []).map((permission) => {
    const base =
      PERMISSION_DESCRIPTIONS[permission] ??
      `Required for ${permission} extension functionality.`;
    const cited = formatPermissionEvidence(evidence.byPermission[permission]);
    return {
      permission,
      justification: cited ? `${base} ${cited}` : base,
    };
  });
  const hostPermissions = manifest.host_permissions ?? [];
  const icons = manifest.icons ?? {};

  const permRows =
    perms.length > 0
      ? perms.map((p) => `| \`${p.permission}\` | ${p.justification} |`).join("\n")
      : "| *(none)* | No API permissions requested. |";

  const hostRows =
    hostPermissions.length > 0
      ? hostPermissions.map((h) => `- \`${h}\``).join("\n")
      : "- *(none)*";

  const iconList =
    Object.keys(icons).length > 0
      ? Object.entries(icons)
          .map(([size, path]) => `- ${size}×${size}: \`${path}\``)
          .join("\n")
      : "- *(none declared)*";

  let localizedSection = "";
  if (locales.length > 0) {
    const localeRows = locales
      .map((l) => {
        const tag = l.isDefault ? `\`${l.locale}\` (default)` : `\`${l.locale}\``;
        const nameCell = `${escapeTableCell(l.name)} (${l.name.length}/${limits.nameMax}${l.nameTooLong ? " ⚠️" : ""})`;
        const descCell = `${escapeTableCell(l.description)} (${l.description.length}/${limits.descriptionMax}${l.descriptionTooLong ? " ⚠️" : ""})`;
        const detailCell = l.detailedDescription ? "Provided" : "Store Dashboard";
        const shotCell =
          l.screenshots && l.screenshots.length > 0
            ? `${l.screenshots.length} (${l.screenshots.every((s) => s.validSize) ? "OK" : "⚠️ size"})`
            : ", ";
        return `| ${tag} | ${nameCell} | ${descCell} | ${detailCell} | ${shotCell} |`;
      })
      .join("\n");

    const detailedBlocks = locales
      .filter((l) => l.detailedDescription || l.subtitle || l.keywords || l.promoText || l.videoUrl)
      .map((l) => {
        const metaLines: string[] = [];
        if (l.subtitle) metaLines.push(`- **Subtitle:** ${l.subtitle}`);
        if (l.keywords) metaLines.push(`- **Keywords:** ${l.keywords}`);
        if (l.promoText) metaLines.push(`- **Promotional text:** ${l.promoText}`);
        if (l.videoUrl) metaLines.push(`- **Video URL:** ${l.videoUrl}`);
        const header = `### \`${l.locale}\` - Store Metadata`;
        return [header, metaLines.join("\n"), l.detailedDescription ?? ""].filter(Boolean).join("\n\n");
      })
      .join("\n\n");

    localizedSection = `
## Localized Store Listings

| Locale | Name (≤${limits.nameMax}) | Short Description (≤${limits.descriptionMax}) | Detailed Description | Screenshots |
| :--- | :--- | :--- | :--- | :--- |
${localeRows}

${getStoreLocalizationNote(cfg.browser, locales.length)}
${detailedBlocks ? `\n${detailedBlocks}\n` : ""}`;
  }

  const privacySection = `
## Privacy & Data Collection Check

- **External fetch origins:** ${evidence.externalOrigins.length > 0 ? evidence.externalOrigins.map((o) => `\`${o}\``).join(", ") : "*(none detected)*"}
- **Sensitive APIs detected:** ${evidence.sensitiveApis.length > 0 ? evidence.sensitiveApis.map((a) => `\`${a}\``).join(", ") : "*(none detected)*"}
- **AMO \`data_collection_permissions\` drift:** ${privacyDrift.drift ? `⚠️ DRIFT DETECTED — ${privacyDrift.reasons.join(" ")}` : "OK"}
`;

  const markdown = `# ${name} (v${version}) - Store Submission Summary

- **Target:** ${cfg.browser} (MV${mv})
- **Audit status:** ${audit.ok ? "PASS" : `FAIL (${audit.findings.filter((f) => f.level === "error").length} errors)`}
${defaultLocale ? `- **Default locale:** \`${defaultLocale}\`\n` : ""}${description ? `- **Short description:** ${description}\n` : ""}
## Permission Justifications

| Permission | Reviewer Justification |
| :--- | :--- |
${permRows}

## Host Permissions

${hostRows}

## Icons

${iconList}
${privacySection}${localizedSection}`;

  let outPath: string | undefined;
  let jsonOutPath: string | undefined;
  if (options.write) {
    outPath = options.outFile ?? join(cfg.rootDir, "STORE_LISTING.md");
    jsonOutPath = options.jsonOutFile ?? join(dirname(outPath), "store-listing.json");
    await Bun.write(outPath, markdown);
    await Bun.write(
      jsonOutPath,
      JSON.stringify(
        {
          name,
          version,
          description,
          defaultLocale,
          browser: cfg.browser,
          manifestVersion: mv,
          locales,
          permissions: perms,
          hostPermissions,
          externalOrigins: evidence.externalOrigins,
          privacyDrift,
          icons,
          auditOk: audit.ok,
        },
        null,
        2,
      ) + "\n",
    );
  }

  return {
    name,
    version,
    description,
    ...(defaultLocale ? { defaultLocale } : {}),
    locales,
    browser: cfg.browser,
    manifestVersion: mv,
    permissions: perms,
    hostPermissions,
    externalOrigins: evidence.externalOrigins,
    privacyDrift,
    icons,
    auditOk: audit.ok,
    markdown,
    outPath,
    jsonOutPath,
  };
}
