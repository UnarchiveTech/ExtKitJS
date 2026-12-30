import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadPlasmoEnvMap } from "../compat/plasmo";

export interface StaticAssetsResult {
  copiedFiles: string[];
  defaultLocale?: string | undefined;
}

function toChromeMessages(obj: Record<string, unknown>): Record<string, { message: string; description?: string | undefined }> {
  const out: Record<string, { message: string; description?: string | undefined }> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "string") {
      out[key] = { message: val };
    } else if (val && typeof val === "object" && "message" in val) {
      out[key] = val as { message: string; description?: string | undefined };
    } else if (val && typeof val === "object" && ("one" in val || "other" in val || "zero" in val)) {
      const pluralKeys = ["zero", "one", "two", "few", "many", "other"] as const;
      const parts: string[] = [];
      for (const pk of pluralKeys) {
        const branch = (val as Record<string, unknown>)[pk];
        if (typeof branch === "string") {
          parts.push(`${pk === "zero" ? "=0" : pk} {${branch}}`);
        }
      }
      if (parts.length > 0) {
        out[key] = { message: `{count, plural, ${parts.join(" ")}}` };
      }
    }
  }
  return out;
}

/**
 * Copies `public/` and `_locales/` (or compiles `locales/*.json` -> `_locales/<lang>/messages.json`) into `outDir`.
 */
/**
 * Scans source files under `srcDir` for `i18n.t("key")` and `getMessage("key")` calls.
 */
export async function collectUsedI18nKeys(srcDir: string): Promise<Set<string>> {
  const used = new Set<string>();
  if (!existsSync(srcDir)) return used;
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,vue,svelte}");
  const keyRe = /\b(?:i18n\.t|getMessage)\(\s*["']([^"']+)["']/g;
  for await (const rel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    const norm = rel.replaceAll("\\", "/");
    if (norm.includes("node_modules/") || norm.startsWith("dist/") || norm.startsWith(".extension/") || norm.startsWith(".extkit/")) continue;
    const text = await Bun.file(join(srcDir, rel)).text();
    keyRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = keyRe.exec(text)) !== null) {
      used.add(m[1]!);
    }
  }
  return used;
}

/**
 * Strips unused locale keys from a Chrome `_locales` messages object,
 * always preserving manifest `__MSG_*` keys like `appName` / `extName`.
 */
export function pruneUnusedLocaleKeys<T extends Record<string, unknown>>(
  messages: T,
  usedKeys: Set<string>,
): T {
  if (usedKeys.size === 0) return messages;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(messages)) {
    if (usedKeys.has(key) || key === "appName" || key === "extName" || key === "appDescription") {
      out[key] = val;
    }
  }
  return out as T;
}

export async function copyStaticAssets(
  srcDir: string,
  outDir: string,
  rootDir = srcDir,
  customLocalesDir?: string,
  copyIgnore: string[] = [],
  pruneUnusedLocales = false,
  customPublicDir?: string,
): Promise<StaticAssetsResult> {
  const copiedFiles: string[] = [];
  let defaultLocale: string | undefined;
  const ignoreGlobs = copyIgnore.map((p) => new Bun.Glob(p));
  const usedI18nKeys = pruneUnusedLocales ? await collectUsedI18nKeys(srcDir) : undefined;

  const baseCandidates = rootDir === srcDir ? [join(srcDir, "public")] : [join(rootDir, "public"), join(srcDir, "public")];
  const publicCandidates = [...new Set([...(customPublicDir ? [customPublicDir] : []), ...baseCandidates])];
  for (const publicDir of publicCandidates) {
    if (!existsSync(publicDir)) continue;
    const glob = new Bun.Glob("**/*");
    for await (const rel of glob.scan({ cwd: publicDir, onlyFiles: true })) {
      const normRel = rel.replaceAll("\\", "/");
      const segs = normRel.split("/");
      if (segs.some((s) => s.startsWith("_") && s !== "_locales")) continue;
      if (ignoreGlobs.some((g) => g.match(normRel))) continue;
      const dest = join(outDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      await Bun.write(dest, Bun.file(join(publicDir, rel)));
      copiedFiles.push(dest);
    }
  }

  const envMap = loadPlasmoEnvMap(rootDir);
  const interpolateString = (text: string) =>
    text.replace(/\$([A-Z0-9_]+)/g, (full, name: string) => envMap[name] ?? full);
  const interpolateJsonValues = (val: unknown): unknown => {
    if (typeof val === "string") return interpolateString(val);
    if (Array.isArray(val)) return val.map(interpolateJsonValues);
    if (val && typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) out[k] = interpolateJsonValues(v);
      return out;
    }
    return val;
  };
  const interpolateLocale = (text: string) => {
    try {
      return JSON.stringify(interpolateJsonValues(JSON.parse(text)), null, 2) + "\n";
    } catch {
      return text.replace(/\$([A-Z0-9_]+)/g, (full, name: string) =>
        envMap[name] !== undefined ? JSON.stringify(envMap[name]).slice(1, -1) : full,
      );
    }
  };

  for (const localesDir of [join(srcDir, "_locales"), join(rootDir, "assets", "_locales")]) {
    if (!existsSync(localesDir)) continue;
    const glob = new Bun.Glob("**/*");
    for await (const rel of glob.scan({ cwd: localesDir, onlyFiles: true })) {
      const dest = join(outDir, "_locales", rel);
      await mkdir(dirname(dest), { recursive: true });
      if (rel.endsWith("messages.json")) {
        const rawText = await Bun.file(join(localesDir, rel)).text();
        await Bun.write(dest, interpolateLocale(rawText));
      } else {
        await Bun.write(dest, Bun.file(join(localesDir, rel)));
      }
      copiedFiles.push(dest);
    }
  }

  // Also support Chrome-style `locales/<lang>/messages.json` (Plasmo) and simplified `locales/<lang>.json`
  const simpleLocaleDirs = [
    ...(customLocalesDir && existsSync(customLocalesDir) ? [customLocalesDir] : []),
    join(srcDir, "locales"),
    ...(rootDir !== srcDir ? [join(rootDir, "locales")] : []),
  ];
  for (const simpleLocalesDir of simpleLocaleDirs) {
    if (!existsSync(simpleLocalesDir)) continue;
    const nestedGlob = new Bun.Glob("*/messages.json");
    for await (const rel of nestedGlob.scan({ cwd: simpleLocalesDir, onlyFiles: true })) {
      const lang = rel.split(/[\\/]/)[0]!;
      const dest = join(outDir, "_locales", lang, "messages.json");
      if (!existsSync(dest)) {
        const rawText = await Bun.file(join(simpleLocalesDir, rel)).text();
        await mkdir(dirname(dest), { recursive: true });
        await Bun.write(dest, interpolateLocale(rawText));
        copiedFiles.push(dest);
      }
      if (!defaultLocale || lang === "en") defaultLocale = lang;
    }
    const glob = new Bun.Glob("*.{json,yml,yaml}");
    for await (const rel of glob.scan({ cwd: simpleLocalesDir, onlyFiles: true })) {
      const lang = rel.replace(/\.(json|ya?ml)$/i, "");
      const dest = join(outDir, "_locales", lang, "messages.json");
      if (!existsSync(dest)) {
        const rawText = await Bun.file(join(simpleLocalesDir, rel)).text();
        const parsed = rel.endsWith(".json") ? JSON.parse(rawText) : Bun.YAML.parse(rawText);
        const raw = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
        const filteredRaw = usedI18nKeys ? pruneUnusedLocaleKeys(raw, usedI18nKeys) : raw;
        const converted = toChromeMessages(filteredRaw);
        if (Object.keys(converted).length > 0) {
          await mkdir(dirname(dest), { recursive: true });
          await Bun.write(dest, interpolateLocale(JSON.stringify(converted, null, 2) + "\n"));
          copiedFiles.push(dest);
        }
      }
      if (!defaultLocale || lang === "en") {
        defaultLocale = lang;
      }
    }
  }

  // Auto-detect default_locale if `_locales/en/messages.json` exists
  if (existsSync(join(outDir, "_locales", "en", "messages.json"))) {
    defaultLocale = "en";
  } else if (existsSync(join(outDir, "_locales"))) {
    const glob = new Bun.Glob("*/messages.json");
    for await (const rel of glob.scan({ cwd: join(outDir, "_locales"), onlyFiles: true })) {
      defaultLocale = rel.split(/[\\/]/)[0];
      break;
    }
  }

  return { copiedFiles, defaultLocale };
}

/**
 * Reads compiled `_locales/<lang>/messages.json` files from `outDir` into a sorted map.
 */
export async function readBuiltLocales(outDir: string): Promise<Map<string, Record<string, string>>> {
  const locales = new Map<string, Record<string, string>>();
  const localesRoot = join(outDir, "_locales");
  if (!existsSync(localesRoot)) return locales;

  const entries: Array<[string, Record<string, string>]> = [];
  const glob = new Bun.Glob("*/messages.json");
  for await (const rel of glob.scan({ cwd: localesRoot, onlyFiles: true })) {
    const lang = rel.split(/[\\/]/)[0]!;
    try {
      const raw = (await Bun.file(join(localesRoot, rel)).json()) as Record<string, { message?: unknown }>;
      const flat: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v === "object" && typeof v.message === "string") {
          flat[k] = v.message;
        }
      }
      entries.push([lang, flat]);
    } catch { /* ignore */ }
  }

  entries.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [lang, flat] of entries) {
    locales.set(lang, flat);
  }
  return locales;
}

/**
 * Resolves `__MSG_<key>__` placeholders in a manifest string against a locale message map.
 */
export function resolveManifestMsg(
  value: string,
  messages?: Record<string, string>,
): { text: string; missingKeys: string[] } {
  const missingKeys: string[] = [];
  const text = value.replace(/__MSG_([A-Za-z0-9_@]+)__/g, (full, key: string) => {
    if (messages && Object.prototype.hasOwnProperty.call(messages, key)) {
      return messages[key]!;
    }
    missingKeys.push(key);
    return full;
  });
  return { text, missingKeys };
}
