/**
 * Built-in WebExtension i18n helper wrapping `browser.i18n` / `chrome.i18n`
 * with ICU pluralization, named `{var}` interpolation, and test fallbacks.
 */

type I18nSubstitutions = string | string[] | number | Record<string, string | number>;

const customMessages = new Map<string, Record<string, string>>();

function selectPluralBranch(branchesRaw: string, count: number, locale: string): string {
  const branches = new Map<string, string>();
  let i = 0;
  while (i < branchesRaw.length) {
    while (i < branchesRaw.length && /\s/.test(branchesRaw[i]!)) i++;
    const keyStart = i;
    while (i < branchesRaw.length && !/[\s{]/.test(branchesRaw[i]!)) i++;
    const key = branchesRaw.slice(keyStart, i);
    while (i < branchesRaw.length && /\s/.test(branchesRaw[i]!)) i++;
    if (!key || branchesRaw[i] !== "{") break;
    i++; // skip '{'
    let depth = 1;
    const valStart = i;
    while (i < branchesRaw.length && depth > 0) {
      if (branchesRaw[i] === "{") depth++;
      else if (branchesRaw[i] === "}") depth--;
      i++;
    }
    branches.set(key, branchesRaw.slice(valStart, i - 1));
  }

  const exactKey = `=${count}`;
  if (branches.has(exactKey)) return branches.get(exactKey)!.replace(/#/g, String(count));

  let category = count === 1 ? "one" : "other";
  try {
    category = new Intl.PluralRules(locale).select(count);
  } catch { /* ignore */ }
  const chosen = branches.get(category) ?? branches.get("other") ?? "";
  return chosen.replace(/#/g, String(count));
}

function formatIcuMessage(template: string, vars: Record<string, string | number>, locale: string): string {
  let out = "";
  let i = 0;
  while (i < template.length) {
    if (template[i] !== "{") {
      out += template[i++];
      continue;
    }
    let depth = 1;
    const start = i + 1;
    i++;
    while (i < template.length && depth > 0) {
      if (template[i] === "{") depth++;
      else if (template[i] === "}") depth--;
      i++;
    }
    const expr = template.slice(start, i - 1);
    const pluralMatch = expr.match(/^([^,]+),\s*plural\s*,\s*([\s\S]+)$/);
    if (pluralMatch) {
      const varName = pluralMatch[1]!.trim();
      const numVal = Number(vars[varName] ?? vars.count ?? vars.n ?? 0);
      const selected = selectPluralBranch(pluralMatch[2]!, Number.isFinite(numVal) ? numVal : 0, locale);
      out += formatIcuMessage(selected, vars, locale);
    } else {
      const trimmed = expr.trim();
      out += trimmed in vars ? String(vars[trimmed]) : `{${expr}}`;
    }
  }
  return out;
}

/** The slice of `browser.i18n` used here. */
interface I18nBrowserApi {
  i18n?: { getMessage?(key: string, substitutions?: string | string[]): string; getUILanguage?(): string };
}

function i18nBrowserApi(): I18nBrowserApi | undefined {
  const g = globalThis as unknown as { browser?: I18nBrowserApi | undefined; chrome?: I18nBrowserApi | undefined };
  return g.browser ?? g.chrome;
}

/**
 * A registered message for `locale`, or for the nearest one: `pt_BR` and `pt-BR` are the same, case does not matter,
 * `de-DE` falls back to `de`, and `de` to a registered `de-AT` or `de-CH` when there is no plain `de`.
 */
function lookupRegistered(locale: string, key: string): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/_/g, "-");
  const wanted = norm(locale);
  const language = wanted.split("-")[0]!;
  const byName = new Map<string, Record<string, string>>();
  for (const [name, messages] of customMessages) byName.set(norm(name), messages);
  for (const candidate of [wanted, language]) {
    const found = byName.get(candidate)?.[key];
    if (found !== undefined) return found;
  }
  for (const [name, messages] of byName) {
    if (name.startsWith(`${language}-`) && messages[key] !== undefined) return messages[key];
  }
  return undefined;
}

export const i18n = {
  registerMessages(locale: string, messages: Record<string, string>): void {
    customMessages.set(locale, { ...(customMessages.get(locale) || {}), ...messages });
  },

  t(
    key: string,
    substitutions?: I18nSubstitutions,
    countOrVars?: number | Record<string, string | number>,
  ): string {
    const locale = i18n.getUILanguage();
    const api = i18nBrowserApi();
    const chromeSubs =
      typeof substitutions === "string" || Array.isArray(substitutions)
        ? substitutions
        : typeof substitutions === "number"
          ? [String(substitutions)]
          : undefined;

    let raw = "";
    if (api?.i18n?.getMessage) {
      raw = api.i18n.getMessage(key, chromeSubs) || "";
    }
    if (!raw) {
      raw = lookupRegistered(locale, key) ?? lookupRegistered("en", key) ?? "";
    }
    if (!raw) return key;

    const vars: Record<string, string | number> = {
      ...(typeof substitutions === "object" && !Array.isArray(substitutions) ? substitutions : {}),
      ...(typeof countOrVars === "object" ? countOrVars : {}),
    };
    if (typeof substitutions === "number") {
      vars.count = substitutions;
      vars.n = substitutions;
    } else if (typeof countOrVars === "number") {
      vars.count = countOrVars;
      vars.n = countOrVars;
    }

    if (raw.includes("{")) {
      return formatIcuMessage(raw, vars, locale);
    }
    return raw;
  },

  getUILanguage(): string {
    const api = i18nBrowserApi();
    if (api?.i18n?.getUILanguage) {
      return api.i18n.getUILanguage();
    }
    return globalThis.navigator?.language || "en";
  },
};
