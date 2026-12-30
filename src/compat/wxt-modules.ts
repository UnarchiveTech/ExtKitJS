// Maps the `modules` of a WXT config (`@wxt-dev/auto-icons`, `@wxt-dev/i18n/module`, ...) to extkit's own modules.
import { posix } from "node:path";
import { autoIcons, type AutoIconsOptions } from "../modules/auto-icons";
import { i18nModule, type I18nModuleOptions } from "../modules/i18n";
import type { ExtkitModule } from "../types";

export interface MappedWxtModule {
  /** Package entry to import the factory from, e.g. `extkitjs/modules/auto-icons`. */
  entry: string;
  /** Local name of the factory, e.g. `autoIcons`. */
  factory: string;
  options: Record<string, unknown>;
  create(): ExtkitModule;
}

export interface WxtModuleMapping {
  modules: MappedWxtModule[];
  warnings: string[];
}

/** Module names that are handled by extkit itself, so nothing needs to be added for them. */
const BUILT_IN_ONLY =
  /^@wxt-dev\/(?:module-(?:react|vue|svelte|solid)|unocss|webextension-polyfill)(?:\/module)?$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** WXT paths are relative to `srcDir`; extkit's are relative to the project. */
function fromSrcDir(srcDir: string, path: string): string {
  return posix.normalize(posix.join(srcDir || ".", path.replaceAll("\\", "/")));
}

/**
 * Reads the `modules` list and the `autoIcons` / `i18n` option blocks of a WXT config. Modules that have an
 * extkit equivalent are mapped with their options; the rest produce a warning that says what to do.
 */
export function mapWxtModules(raw: Record<string, unknown>, defaultLocale: string | undefined): WxtModuleMapping {
  const modules: MappedWxtModule[] = [];
  const warnings: string[] = [];
  const list = Array.isArray(raw["modules"]) ? raw["modules"] : [];
  const srcDir = typeof raw["srcDir"] === "string" ? raw["srcDir"] : "";
  const seen = new Set<string>();

  for (const item of list) {
    if (typeof item !== "string") {
      warnings.push("A WXT module given as a function or object was not migrated; port it to `defineExtkitModule` (see the Modules guide).");
      continue;
    }
    const name = item.replace(/\/module$/, "");
    if (seen.has(name)) continue;
    seen.add(name);

    if (name === "@wxt-dev/auto-icons") {
      const wxt = isRecord(raw["autoIcons"]) ? raw["autoIcons"] : {};
      const options: AutoIconsOptions = {};
      if (typeof wxt["enabled"] === "boolean") options.enabled = wxt["enabled"];
      if (typeof wxt["baseIconPath"] === "string") options.baseIconPath = fromSrcDir(srcDir, wxt["baseIconPath"]);
      else if (srcDir) options.baseIconPath = fromSrcDir(srcDir, "assets/icon.png");
      if (Array.isArray(wxt["sizes"])) options.sizes = wxt["sizes"] as number[];
      if (wxt["developmentIndicator"] === false) options.grayscaleOnDevelopment = false;
      if (wxt["developmentIndicator"] === "overlay") {
        warnings.push('auto-icons: the "overlay" development indicator has no equivalent; development icons are gray instead.');
      }
      modules.push({
        entry: "extkitjs/modules/auto-icons",
        factory: "autoIcons",
        options: options as Record<string, unknown>,
        create: () => autoIcons(options),
      });
    } else if (name === "@wxt-dev/i18n") {
      if (!defaultLocale) {
        warnings.push("i18n: manifest.default_locale is not set, so the i18n module was not added (WXT skips it too).");
        continue;
      }
      const wxt = isRecord(raw["i18n"]) ? raw["i18n"] : {};
      const options: I18nModuleOptions = { defaultLocale };
      if (typeof wxt["localesDir"] === "string") options.localesDir = wxt["localesDir"];
      else options.localesDir = fromSrcDir(srcDir, "locales");
      modules.push({
        entry: "extkitjs/modules/i18n",
        factory: "i18nModule",
        options: options as Record<string, unknown>,
        create: () => i18nModule(options),
      });
      warnings.push(
        "i18n: extkit reads messages with `i18n.t(\"nested_key\")` (nested keys are joined with `_`, not `.`), and WXT's plural objects are not supported. Review your translation files and calls.",
      );
    } else if (name === "@wxt-dev/analytics") {
      warnings.push(
        "analytics: provider settings live in app.config.ts in WXT. Add `analyticsModule({ providers: [...] })` from `extkitjs/modules/analytics` to `modules` (see the Modules guide); `#analytics` and `@wxt-dev/analytics` imports already work.",
      );
    } else if (!BUILT_IN_ONLY.test(item)) {
      warnings.push(`WXT module "${item}" has no extkit equivalent; port it with \`defineExtkitModule\` (see the Modules guide).`);
    }
  }
  return { modules, warnings };
}

/** `import` lines and the `modules: [...]` expression for a generated extkit.config.ts. */
export function renderModules(mapped: MappedWxtModule[]): { imports: string; expression: string } {
  const imports = mapped.map((m) => `import ${m.factory} from ${JSON.stringify(m.entry)};`).join("\n");
  const calls = mapped.map((m) => {
    const keys = Object.keys(m.options);
    return `${m.factory}(${keys.length ? JSON.stringify(m.options) : ""})`;
  });
  return { imports, expression: `[${calls.join(", ")}]` };
}
