// `extkitjs/modules/i18n`: write translations in YAML, JSON5 or JSON with nested keys; get `_locales/*/messages.json`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join, resolve } from "node:path";
import { emitFile, mergeManifest } from "../modules";
import type { ExtkitModule } from "../types";

export interface I18nModuleOptions {
  /** Folder with one file per language (`en.yml`, `de.json5`, `pt-BR.json`). Default `locales`. */
  localesDir?: string;
  /** The language used when a user's language is missing; its file must exist. Default `en`. */
  defaultLocale?: string | undefined;
  /** Warn about keys a language lacks. Default `true`. */
  warnMissing?: boolean;
}

export interface ChromeMessage {
  message: string;
  description?: string | undefined;
  placeholders?: Record<string, { content: string; example?: string | undefined }> | undefined;
}
export type ChromeMessages = Record<string, ChromeMessage>;

const KEY = /^[A-Za-z0-9_@]+$/;
const LOCALE = /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})*$/;

/** `pt-BR` -> `pt_BR`, the form `_locales` folders use. */
export function toChromeLocale(name: string): string {
  return name.replaceAll("-", "_");
}

function parseFile(path: string, text: string): unknown {
  const ext = extname(path).toLowerCase();
  const bun = Bun as unknown as { YAML?: { parse(s: string): unknown }; JSON5?: { parse(s: string): unknown } };
  if (ext === ".json") return JSON.parse(text);
  if (ext === ".json5") {
    if (!bun.JSON5) throw new Error("JSON5 needs Bun 1.3 or newer.");
    return bun.JSON5.parse(text);
  }
  if (!bun.YAML) throw new Error("YAML needs Bun 1.2.21 or newer.");
  return bun.YAML.parse(text);
}

/**
 * Turns a parsed translation file into Chrome's messages format. Nested keys are joined with `_`
 * (`popup: { title: "Hi" }` is `popup_title`); an object with a `message` string is one message with its
 * `description` and `placeholders` kept.
 */
export function flattenMessages(tree: unknown, file: string): ChromeMessages {
  const out: ChromeMessages = {};
  const walk = (node: unknown, path: string[]) => {
    const key = path.join("_");
    if (typeof node === "string") {
      if (path.length === 0) throw new Error(`${file}: the top level must be an object of messages.`);
      add(key, { message: node });
      return;
    }
    if (node && typeof node === "object" && !Array.isArray(node)) {
      const obj = node as Record<string, unknown>;
      if (path.length > 0 && typeof obj.message === "string") {
        const { message, description, placeholders, ...rest } = obj as Record<string, unknown>;
        const extra = Object.keys(rest);
        if (extra.length > 0) throw new Error(`${file}: "${key}" has unknown field${extra.length > 1 ? "s" : ""} ${extra.join(", ")}.`);
        add(key, {
          message: message as string,
          ...(typeof description === "string" ? { description } : {}),
          ...(placeholders && typeof placeholders === "object" ? { placeholders: placeholders as ChromeMessage["placeholders"] } : {}),
        });
        return;
      }
      for (const [k, v] of Object.entries(obj)) walk(v, [...path, k]);
      return;
    }
    throw new Error(`${file}: "${key || "(top level)"}" must be text or an object, not ${Array.isArray(node) ? "a list" : typeof node}.`);
  };
  const add = (key: string, message: ChromeMessage) => {
    if (!KEY.test(key)) {
      throw new Error(`${file}: "${key}" is not a valid message name; use letters, digits and "_" (nested keys are joined with "_").`);
    }
    if (key in out) throw new Error(`${file}: "${key}" is defined twice (after joining nested keys with "_").`);
    out[key] = message;
  };
  walk(tree, []);
  return out;
}

export interface CompiledLocales {
  /** Chrome locale code -> messages. */
  locales: Record<string, ChromeMessages>;
  warnings: string[];
}

/** Reads every language file in `dir` and checks them against the default language. */
export function compileLocales(dir: string, defaultLocale: string, warnMissing = true): CompiledLocales {
  if (!existsSync(dir)) throw new Error(`Locales folder not found: ${dir}`);
  const locales: Record<string, ChromeMessages> = {};
  const origin: Record<string, string> = {};
  for (const entry of readdirSync(dir).sort()) {
    const ext = extname(entry).toLowerCase();
    if (![".json", ".json5", ".yml", ".yaml"].includes(ext)) continue;
    const name = entry.slice(0, -ext.length);
    if (!LOCALE.test(name)) throw new Error(`${entry}: "${name}" is not a language code (examples: en, de, pt-BR).`);
    const code = toChromeLocale(name);
    if (code in locales) throw new Error(`${entry} and ${origin[code]} are both the language "${code}".`);
    let tree: unknown;
    try {
      tree = parseFile(entry, readFileSync(join(dir, entry), "utf8"));
    } catch (err) {
      throw new Error(`${entry}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    locales[code] = flattenMessages(tree ?? {}, entry);
    origin[code] = entry;
  }
  const fallback = toChromeLocale(defaultLocale);
  if (!locales[fallback]) {
    throw new Error(`No file for the default language "${defaultLocale}" in ${dir} (found: ${Object.keys(locales).join(", ") || "none"}).`);
  }
  const warnings: string[] = [];
  if (warnMissing) {
    const base = new Set(Object.keys(locales[fallback]!));
    for (const [code, messages] of Object.entries(locales)) {
      if (code === fallback) continue;
      const have = new Set(Object.keys(messages));
      const missing = [...base].filter((k) => !have.has(k));
      const extra = [...have].filter((k) => !base.has(k));
      if (missing.length > 0) warnings.push(`${origin[code]} is missing ${missing.length} message${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`);
      if (extra.length > 0) warnings.push(`${origin[code]} has ${extra.length} message${extra.length > 1 ? "s" : ""} the default language lacks: ${extra.join(", ")}`);
    }
  }
  return { locales, warnings };
}

/**
 * Compiles `locales/*.{yml,yaml,json5,json}` to `_locales/<language>/messages.json` on every build, and sets
 * `default_locale`. Translation files are checked when the config loads, so a typo stops the build with the file
 * and key named.
 */
export function i18nModule(options: I18nModuleOptions = {}): ExtkitModule {
  return {
    name: "extkitjs/modules/i18n",
    setup(config) {
      const dirOption = options.localesDir ?? "locales";
      const dir = isAbsolute(dirOption) ? dirOption : resolve(config.rootDir, dirOption);
      const defaultLocale = options.defaultLocale ?? "en";
      const { locales, warnings } = compileLocales(dir, defaultLocale, options.warnMissing ?? true);
      if (!config.suppressWarnings) for (const w of warnings) console.warn(`[extkit] i18n: ${w}`);
      mergeManifest(config, { default_locale: toChromeLocale(defaultLocale) });
      for (const code of Object.keys(locales)) {
        // The config is loaded again on every build, so an edit during `extkit dev` is picked up.
        emitFile(config, `_locales/${code}/messages.json`, JSON.stringify(locales[code], null, 2) + "\n");
      }
    },
  };
}

export default i18nModule;
