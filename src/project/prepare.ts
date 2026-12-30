import { existsSync, readFileSync } from "node:fs";
import { FIREFOX_API_TYPES } from "./firefox-api-types";
import { resolveInstalled } from "../util/installed";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfig, type LoadConfigOverrides } from "../config";
import { detectPlasmoParcelrcWarning, isPlasmoProject, loadPlasmoEnvMap } from "../compat/plasmo";

export interface PrepareResult {
  extkitDir: string;
  importsDtsPath: string;
  tsconfigPath: string;
  i18nKeys: string[];
  autoImportFiles?: string[];
  plasmoEnvDtsPath?: string;
  warnings?: string[];
}

async function collectI18nKeys(
  rootDir: string,
  srcDir: string,
  customLocalesDir?: string,
): Promise<string[]> {
  const candidates = [
    ...(customLocalesDir
      ? [join(customLocalesDir, "en.json"), join(customLocalesDir, "en.yml"), join(customLocalesDir, "en.yaml")]
      : []),
    join(srcDir, "_locales", "en", "messages.json"),
    join(rootDir, "public", "_locales", "en", "messages.json"),
    join(srcDir, "locales", "en.json"),
    join(srcDir, "locales", "en.yml"),
    join(srcDir, "locales", "en.yaml"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const rawText = await Bun.file(path).text();
      const parsed = path.endsWith(".json") ? JSON.parse(rawText) : Bun.YAML.parse(rawText);
      return parsed && typeof parsed === "object" ? Object.keys(parsed as Record<string, unknown>).sort() : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Generates `.extkit/types/imports.d.ts` and `.extkit/tsconfig.json` for `#imports`
 * autocomplete, typed `i18n.t()` keys, and TypeScript type-checking.
 */
/** True when `@types/chrome` can be found from the project (here, a parent folder, or by resolution). */
export const UNTYPED_BROWSER_HINT =
  "[extkit] @types/chrome is not installed, so `browser` is untyped (`any`) and `chrome` is not found. Add them with `bun add -d @types/chrome`, then run `extkit prepare`.";

export function chromeTypesInstalled(rootDir: string): boolean {
  if (
    existsSync(join(rootDir, "node_modules", "@types", "chrome")) ||
    existsSync(join(rootDir, "..", "node_modules", "@types", "chrome")) ||
    existsSync(join(rootDir, "..", "..", "node_modules", "@types", "chrome"))
  ) {
    return true;
  }
  try {
    resolveInstalled("@types/chrome/package.json", rootDir);
    return true;
  } catch {
    return false;
  }
}

/**
 * A project `tsconfig.json` that extends `.extkit/tsconfig.json` but sets its own `files` or `include`
 * replaces the generated list, so the generated chrome types never reach the project. Returns what to tell
 * the user, or undefined when all is well (or the tsconfig is not one we can judge).
 */
export function tsconfigMissesChromeTypes(rootDir: string): string | undefined {
  if (!chromeTypesInstalled(rootDir)) return undefined;
  const path = join(rootDir, "tsconfig.json");
  if (!existsSync(path)) return undefined;
  let config: { extends?: unknown; files?: unknown; include?: unknown };
  try {
    config = Bun.JSONC.parse(readFileSync(path, "utf8")) as typeof config; // tsconfig allows comments and trailing commas
  } catch {
    return undefined; // not something we can read: leave it alone
  }
  const parent = Array.isArray(config.extends) ? config.extends : [config.extends];
  if (!parent.some((p) => typeof p === "string" && p.replaceAll("\\", "/").includes(".extkit/tsconfig.json"))) return undefined;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.replaceAll("\\", "/")) : []);
  const files = list(config.files);
  const include = list(config.include);
  if (config.files === undefined && config.include === undefined) return undefined; // inherits the generated list
  if (files.some((f) => f.endsWith("extkit-browser.d.ts")) || include.some((i) => i.includes(".extkit"))) return undefined;
  return 'tsconfig.json sets its own "files"/"include", which replaces the list in .extkit/tsconfig.json, so the chrome types (.extkit/types/extkit-browser.d.ts) are not part of your project and chrome/browser stay untyped. Use "include": ["./**/*", "./.extkit/types/**/*.d.ts"] and remove "files".';
}

export async function prepareProject(
  rootDir = process.cwd(),
  overrides: LoadConfigOverrides = {},
): Promise<PrepareResult> {
  const config = await loadConfig(rootDir, overrides);
  const extkitDir = join(config.rootDir, ".extkit");
  const typesDir = join(extkitDir, "types");
  await mkdir(typesDir, { recursive: true });

  const i18nKeys = await collectI18nKeys(config.rootDir, config.srcDir, config.i18n?.localesDir);
  const keyUnion =
    i18nKeys.length > 0 ? i18nKeys.map((k) => JSON.stringify(k)).join(" | ") : "string";

  const declaredPerms = new Set<string>(
    Array.isArray(config.manifest.permissions)
      ? config.manifest.permissions.filter((p): p is string => typeof p === "string")
      : [],
  );
  const permGatedApis: Array<[string, string]> = [
    [
      "storage",
      `storage: {
      onChanged: ExtkitEvent<(changes: Record<string, ExtkitStorageChange>, areaName: string) => void>;
      local: any;
      sync: any;
      session: any;
      managed: any;
      [key: string]: any;
    };`,
    ],
    [
      "tabs",
      `tabs: {
      onActivated: ExtkitEvent<(activeInfo: { tabId: number; windowId: number }) => void>;
      onUpdated: ExtkitEvent<(tabId: number, changeInfo: Record<string, any>, tab: any) => void>;
      onRemoved: ExtkitEvent<(tabId: number, removeInfo: { windowId: number; isWindowClosing: boolean }) => void>;
      onCreated: ExtkitEvent<(tab: any) => void>;
      [key: string]: any;
    };`,
    ],
    ["scripting", "scripting: Record<string, any>;"],
    ["sidePanel", "sidePanel: Record<string, any>;"],
    [
      "cookies",
      `cookies: {
      onChanged: ExtkitEvent<(changeInfo: { removed: boolean; cookie: any; cause: string }) => void>;
      [key: string]: any;
    };`,
    ],
    [
      "alarms",
      `alarms: {
      onAlarm: ExtkitEvent<(alarm: { name: string; scheduledTime: number; periodInMinutes?: number }) => void>;
      [key: string]: any;
    };`,
    ],
    [
      "notifications",
      `notifications: {
      onClicked: ExtkitEvent<(notificationId: string) => void>;
      onClosed: ExtkitEvent<(notificationId: string, byUser: boolean) => void>;
      [key: string]: any;
    };`,
    ],
    ["offscreen", "offscreen: Record<string, any>;"],
    ["declarativeNetRequest", "declarativeNetRequest: Record<string, any>;"],
    ["declarativeContent", "declarativeContent: { onPageChanged: ExtkitEvent<() => void>; [key: string]: any };"],
    ["userScripts", "userScripts: Record<string, any>;"],
    [
      "contextMenus",
      `contextMenus: {
      onClicked: ExtkitEvent<(info: any, tab?: any) => void>;
      [key: string]: any;
    };`,
    ],
    ["nativeMessaging", "nativeMessaging: Record<string, any>;"],
    ["history", "history: Record<string, any>;"],
    ["bookmarks", "bookmarks: Record<string, any>;"],
    ["webRequest", "webRequest: Record<string, any>;"],
    ["webNavigation", "webNavigation: { onCommitted: ExtkitEvent<(details: any) => void>; onCompleted: ExtkitEvent<(details: any) => void>; [key: string]: any };"],
    ["downloads", "downloads: { onChanged: ExtkitEvent<(delta: any) => void>; [key: string]: any };"],
  ];
  const permApiLines = permGatedApis
    .filter(([perm]) => declaredPerms.has(perm))
    .map(([, decl]) => `  ${decl}`)
    .join("\n");

  const localPkgName = (["extkitjs", "extkitjs"] as const).find((name) => {
    if (existsSync(join(config.rootDir, "node_modules", name))) return true;
    try {
      resolveInstalled(name, config.rootDir);
      return true;
    } catch {
      return false;
    }
  });
  const hasLocalExtkit = Boolean(localPkgName);
  const standaloneDecls = hasLocalExtkit
    ? ""
    : `
declare module "extkitjs" {
  export function defineConfig<T>(config: T): T;
  export const storage: ExtkitStorageApi;
  export const browser: Record<string, any>;
  export const i18n: { t: (key: string, substitutions?: string | string[]) => string; getUILanguage: () => string };
  export function defineBackground(fnOrDef: any): any;
  export function defineContentScript(def: any): any;
  export function defineUnlistedScript(def: any): any;
  export function injectScript(path: string, opts?: any): Promise<void>;
  export function createContentScriptContext(): any;
  export function createShadowRootUi(ctxOrOpts: any, opts?: any): any;
  export function registerRuntimeContentScript(opts: any): Promise<void>;
  export function defineAgentTool(tool: any): any;
  export function unregisterAgentTool(name: string): void;
  export function provideAgentContext(ctx: any): void;
  export function clearAgentContext(): void;
  export function defineNetRules(rules: any[]): any[];
  export function defineAppConfig<T>(cfg: T): T;
  export function useAppConfig(): any;
  export function splitShadowRootCss(css: string): { documentCss: string; shadowCss: string };
  export function registerRpcService(name: string, impl: any): any;
  export function createRpcClient(name: string): any;
  export function ensureOffscreenDocument(opts: any): Promise<void>;
  export function registerUserScript(opts: any): Promise<void>;
  export function executeUserScript(opts: any): Promise<any>;
  export function openSidePanel(opts?: any): Promise<void>;
  export function keepAlive(opts?: any): () => void;
}
declare module "extkitjs/client" {
  export const storage: ExtkitStorageApi;
  export const browser: Record<string, any>;
  export const i18n: { t: (key: string, substitutions?: string | string[]) => string; getUILanguage: () => string };
  export function defineBackground(fnOrDef: any): any;
  export function defineContentScript(def: any): any;
  export function defineUnlistedScript(def: any): any;
  export function injectScript(path: string, opts?: any): Promise<void>;
  export function createContentScriptContext(): any;
  export function createShadowRootUi(ctxOrOpts: any, opts?: any): any;
  export function registerRpcService(name: string, impl: any): any;
  export function createRpcClient(name: string): any;
  export function registerMainWorldRpcRelay(allowed?: string[]): () => void;
  export function createMainWorldRpcClient(name: string): any;
}
declare module "*?script" {
  const path: string;
  export default path;
}
declare module "*?script&module" {
  const path: string;
  export default path;
}
declare module "extkitjs/storage" {
  export const storage: ExtkitStorageApi;
}
`;

  const importsDtsPath = join(typesDir, "imports.d.ts");
  const importsDtsBody = `// Auto-generated by extkit prepare
interface ExtkitStorageChange<T = any> {
  oldValue?: T;
  newValue?: T;
}
interface ExtkitStorageItem<T = any> {
  key: string;
  getValue(): Promise<T>;
  setValue(value: T): Promise<void>;
  removeValue(): Promise<void>;
  watch(cb: (newValue: T, oldValue: T) => void): () => void;
  getMeta(): Promise<Record<string, any>>;
  setMeta(meta: Record<string, any>): Promise<void>;
}
interface ExtkitStorageApi {
  defineItem<T = any>(
    key: string,
    options: {
      fallback: T;
      version?: number | undefined;
      migrations?: Record<number, (prev: any) => any>;
      onMigrationComplete?: (val: T, version: number) => void;
    },
  ): ExtkitStorageItem<T>;
  defineSecureItem<T = any>(
    key: string,
    options: {
      fallback: T;
      password: string;
      salt?: string;
      version?: number | undefined;
      migrations?: Record<number, (prev: any) => any>;
      onMigrationComplete?: (val: T, version: number) => void;
    },
  ): ExtkitStorageItem<T>;
  getItem<T = any>(key: string): Promise<T | null>;
  setItem<T = any>(key: string, value: T): Promise<void>;
  removeItem(key: string): Promise<void>;
  watch<T = any>(key: string, cb: (newValue: T, oldValue: T) => void): () => void;
  snapshot(area: "local" | "sync" | "session" | "managed"): Promise<Record<string, any>>;
  restore(area: "local" | "sync" | "session" | "managed", data: Record<string, any>): Promise<void>;
}
interface ExtkitEvent<T extends (...args: any[]) => any = (...args: any[]) => any> {
  addListener(callback: T, ...extra: any[]): void;
  removeListener(callback: T): void;
  hasListener(callback: T): boolean;
  hasListeners(): boolean;
  addRules?(rules: any[], callback?: (rules: any[]) => void): void;
  removeRules?(ruleIdentifiers?: string[], callback?: () => void): void;
  getRules?(ruleIdentifiers?: string[] | ((rules: any[]) => void), callback?: (rules: any[]) => void): void;
}

declare module "#imports" {
  export type I18nMessageKey = ${keyUnion};

  export type DeclaredExtensionPermission = ${
    declaredPerms.size > 0
      ? [...declaredPerms].sort().map((p) => JSON.stringify(p)).join(" | ")
      : "never"
  };

  export interface PermissionScopedBrowser {
    runtime: {
      id: string;
      getURL(path: string): string;
      sendMessage(message: any): Promise<any>;
      onMessage: ExtkitEvent<(message: any, sender: any, sendResponse: (response?: any) => void) => boolean | Promise<any> | void>;
      onInstalled: ExtkitEvent<(details: { reason: string; previousVersion?: string; id?: string | undefined }) => void>;
      onStartup: ExtkitEvent<() => void>;
      onConnect: ExtkitEvent<(port: any) => void>;
      lastError?: { message?: string };
      [key: string]: any;
    };
    i18n: {
      getMessage(messageName: string, substitutions?: string | string[]): string;
      getUILanguage(): string;
      [key: string]: any;
    };
    action: Record<string, any>;
    extension: Record<string, any>;
    windows: {
      onFocusChanged: ExtkitEvent<(windowId: number) => void>;
      onRemoved: ExtkitEvent<(windowId: number) => void>;
      [key: string]: any;
    };
    commands: {
      onCommand: ExtkitEvent<(command: string, tab?: any) => void>;
      [key: string]: any;
    };
    omnibox: {
      onInputStarted: ExtkitEvent<() => void>;
      onInputChanged: ExtkitEvent<(text: string, suggest: (suggestResults: Array<{ content: string; description: string }>) => void) => void>;
      onInputEntered: ExtkitEvent<(text: string, disposition: string) => void>;
      [key: string]: any;
    };
    permissions: {
      onAdded: ExtkitEvent<(permissions: { permissions?: string[]; origins?: string[] }) => void>;
      onRemoved: ExtkitEvent<(permissions: { permissions?: string[]; origins?: string[] }) => void>;
      [key: string]: any;
    };
${permApiLines}
  }

  export {
    defineBackground,
    defineContentScript,
    createShadowRootUi,
    registerRuntimeContentScript,
    defineAgentTool,
    unregisterAgentTool,
    provideAgentContext,
    clearAgentContext,
    defineNetRules,
    defineAppConfig,
    useAppConfig,
    splitShadowRootCss,
    registerRpcService,
    createRpcClient,
    ensureOffscreenDocument,
    registerUserScript,
    executeUserScript,
    openSidePanel,
    keepAlive,
  } from "extkitjs";

  export const storage: ExtkitStorageApi;

  export const browser: PermissionScopedBrowser;

  export const i18n: {
    t: (key: I18nMessageKey | (string & {}), substitutions?: string | string[] | number | Record<string, string | number>, countOrVars?: number | Record<string, string | number>) => string;
    getUILanguage: () => string;
  };

  export { analytics, createAnalytics } from "extkitjs/analytics";
}

declare module "#analytics" {
  export { analytics, createAnalytics } from "extkitjs/analytics";
}
${standaloneDecls}`;
  await Bun.write(
    importsDtsPath,
    localPkgName && localPkgName !== "extkitjs"
      ? importsDtsBody.replaceAll('"extkit', `"${localPkgName}`)
      : importsDtsBody,
  );

  const extkitBrowserDtsPath = join(typesDir, "extkit-browser.d.ts");
  const hasChromeTypes = chromeTypesInstalled(config.rootDir);
  if (hasChromeTypes) {
    await Bun.write(
      extkitBrowserDtsPath,
      `/// <reference types="chrome" />\nimport type {} from "${localPkgName ?? "extkitjs"}";\n${FIREFOX_API_TYPES}\ndeclare module "${localPkgName ?? "extkitjs"}" {\n  interface BrowserApiAugmentation {\n    browser: typeof chrome & ExtkitFirefoxApi;\n  }\n}\n`,
    );
  }

  const plasmoEnvKeys = Object.keys(loadPlasmoEnvMap(config.rootDir))
    .filter((k) => k.startsWith("PLASMO_PUBLIC_"))
    .sort();
  let plasmoEnvDtsPath: string | undefined;
  if (isPlasmoProject(config.rootDir) || plasmoEnvKeys.length > 0) {
    plasmoEnvDtsPath = join(typesDir, "plasmo-env.d.ts");
    const propLines = plasmoEnvKeys.map((k) => `    readonly ${k}: string;`).join("\n");
    const body = `// Auto-generated by extkit prepare for PLASMO_PUBLIC_* env vars
declare namespace NodeJS {
  interface ProcessEnv {
${propLines ? `${propLines}\n` : ""}    readonly [key: \`PLASMO_PUBLIC_\${string}\`]: string | undefined;
  }
}
interface ImportMetaEnv {
${propLines ? `${propLines}\n` : ""}  readonly [key: \`PLASMO_PUBLIC_\${string}\`]: string | undefined;
}
`;
    await Bun.write(plasmoEnvDtsPath, body);
  }
  const parcelWarning = isPlasmoProject(config.rootDir)
    ? detectPlasmoParcelrcWarning(config.rootDir)
    : undefined;
  const tsconfigWarning = tsconfigMissesChromeTypes(config.rootDir);
  // A TypeScript project without @types/chrome has `browser` and `chrome` typed as any, which hides mistakes: say how to fix it.
  const untypedWarning = !hasChromeTypes && existsSync(join(config.rootDir, "tsconfig.json")) ? UNTYPED_BROWSER_HINT : undefined;
  const warnings = [...(parcelWarning ? [parcelWarning] : []), ...(tsconfigWarning ? [`[extkit] ${tsconfigWarning}`] : []), ...(untypedWarning ? [untypedWarning] : [])];
  if (!config.suppressWarnings) {
    for (const w of warnings) console.warn(w);
  }

  const customDirs = (config.imports?.dirs ?? []).map((d) =>
    resolve(config.rootDir, d).replaceAll("\\", "/"),
  );
  const autoImportFiles: string[] = [];
  for (const dir of customDirs) {
    if (!existsSync(dir)) continue;
    const g = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs}");
    for await (const rel of g.scan({ cwd: dir, onlyFiles: true })) {
      autoImportFiles.push(join(dir, rel).replaceAll("\\", "/"));
    }
  }

  const tsconfigPath = join(extkitDir, "tsconfig.json");
  await Bun.write(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "bundler",
          jsx: "react-jsx",
          noEmit: true,
          skipLibCheck: true,
          strict: true,
        },
        files: [
          "./types/imports.d.ts",
          ...(hasChromeTypes ? ["./types/extkit-browser.d.ts"] : []),
          ...(plasmoEnvDtsPath ? ["./types/plasmo-env.d.ts"] : []),
        ],
        include: ["../**/*", "./types/**/*.d.ts", ...customDirs.map((d) => `${d}/**/*`)],
      },
      null,
      2,
    ) + "\n",
  );

  await config.hooks["prepare:types"]?.({
    config,
    logger: {
      info: (...args: unknown[]) => console.log("[extkit]", ...args),
      warn: (...args: unknown[]) => console.warn("[extkit]", ...args),
      error: (...args: unknown[]) => console.error("[extkit]", ...args),
      debug: (...args: unknown[]) => {
        if (config.debug || process.env.DEBUG) console.debug("[extkit]", ...args);
      },
    },
  });

  return {
    extkitDir,
    importsDtsPath,
    tsconfigPath,
    i18nKeys,
    autoImportFiles,
    ...(plasmoEnvDtsPath ? { plasmoEnvDtsPath } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export { resolveRuntimeModule } from "../util/runtime-resolve";
export {
  createAutoImportsPlugin,
  createJsoncPlugin,
  createAliasPlugin,
  createPublicPassthroughPlugin,
  createMonorepoPackageFallbackPlugin,
  createExtensionAssetsPlugin,
  createMainWorldAssetsPlugin,
  createQueryImportsPlugin,
} from "../build/bundler-plugins";
