import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { loadConfig, type LoadConfigOverrides } from "./config";
import { detectPlasmoParcelrcWarning, isPlasmoProject, loadPlasmoEnvMap } from "./plasmo";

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
      Bun.resolveSync(name, config.rootDir);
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
      version?: number;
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
      version?: number;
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
      onInstalled: ExtkitEvent<(details: { reason: string; previousVersion?: string; id?: string }) => void>;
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
  const hasChromeTypes =
    existsSync(join(config.rootDir, "node_modules", "@types", "chrome")) ||
    existsSync(join(config.rootDir, "..", "node_modules", "@types", "chrome")) ||
    existsSync(join(config.rootDir, "..", "..", "node_modules", "@types", "chrome")) ||
    (() => {
      try {
        Bun.resolveSync("@types/chrome/package.json", config.rootDir);
        return true;
      } catch {
        return false;
      }
    })();
  if (hasChromeTypes) {
    await Bun.write(
      extkitBrowserDtsPath,
      `/// <reference types="chrome" />\nimport type {} from "${localPkgName ?? "extkitjs"}";\ndeclare module "${localPkgName ?? "extkitjs"}" {\n  interface BrowserApiAugmentation {\n    browser: typeof chrome;\n  }\n}\n`,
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
  const warnings = parcelWarning ? [parcelWarning] : [];
  if (parcelWarning && !config.suppressWarnings) {
    console.warn(parcelWarning);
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

import { resolveRuntimeModule } from "./runtime-resolve";
export { resolveRuntimeModule };

/**
 * BunPlugin resolving `#imports` virtual module to `extkit` runtime exports.
 */
export function createAutoImportsPlugin(): BunPlugin {
  const clientEntry = resolveRuntimeModule("client");
  const storageEntry = resolveRuntimeModule("storage");
  const reactEntry = resolveRuntimeModule("react");
  const analyticsEntry = resolveRuntimeModule("analytics");
  return {
    name: "extkit-auto-imports",
    setup(builder) {
      builder.onResolve({ filter: /^#imports$/ }, () => ({
        path: "extkit-virtual-imports",
        namespace: "extkit-virtual",
      }));

      builder.onResolve({ filter: /^#analytics$/ }, () => ({
        path: analyticsEntry,
      }));

      builder.onResolve({ filter: /^(?:extkit|extkitjs)\/(client|storage|react|analytics)$/ }, (args) => {
        try {
          if (args.importer) {
            return { path: Bun.resolveSync(args.path, dirname(args.importer)) };
          }
        } catch {
          // Standalone CLI execution without node_modules/extkit: resolve to bundled runtime module
        }
        const sub = args.path.slice(args.path.indexOf("/") + 1);
        const resolved =
          sub === "storage"
            ? storageEntry
            : sub === "react"
              ? reactEntry
              : sub === "analytics"
                ? analyticsEntry
                : clientEntry;
        return { path: resolved };
      });

      builder.onResolve(
        {
          filter:
            /^wxt\/(browser|storage|client|sandbox|utils\/(?:define-background|define-content-script|define-unlisted-script|inject-script|content-script-context|shadow-root-ui|integrated-ui|iframe-ui|match-patterns|define-wxt-plugin|storage))$/,
        },
        (args) => ({
          path: args.path,
          namespace: "extkit-wxt-utils",
        }),
      );

      builder.onLoad({ filter: /.*/, namespace: "extkit-wxt-utils" }, (args) => {
        const quoted = JSON.stringify(clientEntry);
        if (args.path === "wxt/browser") {
          return { contents: `export { browser, browser as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/storage" || args.path === "wxt/utils/storage") {
          return { contents: `export { storage, storage as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-background") {
          return { contents: `export { defineBackground, defineBackground as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-content-script") {
          return { contents: `export { defineContentScript, defineContentScript as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-unlisted-script") {
          return { contents: `export { defineUnlistedScript, defineUnlistedScript as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/inject-script") {
          return { contents: `export { injectScript } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/content-script-context") {
          return { contents: `export { createContentScriptContext as ContentScriptContext } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/shadow-root-ui") {
          return { contents: `export { createShadowRootUi } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/integrated-ui") {
          return { contents: `export { createIntegratedUi } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/iframe-ui") {
          return { contents: `export { createIframeUi } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/match-patterns") {
          return { contents: `export { MatchPattern } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-wxt-plugin") {
          return { contents: `export { defineWxtPlugin } from ${quoted};`, loader: "ts" };
        }
        return {
          contents: `export { defineBackground, defineContentScript, defineUnlistedScript, injectScript, createShadowRootUi, createIntegratedUi, createIframeUi, MatchPattern, defineWxtPlugin, getEntrypoint } from ${quoted};`,
          loader: "ts",
        };
      });

      builder.onLoad({ filter: /^extkit-virtual-imports$/, namespace: "extkit-virtual" }, () => ({
        contents: `export {
  defineBackground,
  defineContentScript,
  defineUnlistedScript,
  injectScript,
  createContentScriptContext,
  createShadowRootUi,
  registerRuntimeContentScript,
  defineAgentTool,
  getAgentTools,
  executeAgentTool,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
  defineNetRules,
  defineAppConfig,
  useAppConfig,
  ensureOffscreenDocument,
  registerUserScript,
  executeUserScript,
  openSidePanel,
  keepAlive,
  splitShadowRootCss,
  registerRpcService,
  createRpcClient,
  storage,
  browser,
  i18n,
} from ${JSON.stringify(clientEntry)};
`,
        loader: "ts",
      }));
    },
  };
}

/**
 * Built-in `.jsonc` loader powered by `Bun.JSONC.parse()` (no `jsonc-parser` dep needed).
 */
export function createJsoncPlugin(): BunPlugin {
  const cache = new Map<string, { contents: string; loader: "json" }>();
  return {
    name: "extkit-jsonc",
    setup(builder) {
      builder.onLoad({ filter: /\.jsonc$/ }, async (args) => {
        const hit = cache.get(args.path);
        if (hit) return hit;
        const parsed = Bun.JSONC.parse(await Bun.file(args.path).text());
        const out = {
          contents: JSON.stringify(parsed),
          loader: "json" as const,
        };
        cache.set(args.path, out);
        return out;
      });
    },
  };
}

/**
 * BunPlugin resolving configured path aliases (`alias: { "@": "src", ... }`).
 */
export function createAliasPlugin(alias: Record<string, string>): BunPlugin {
  const entries = Object.entries(alias).sort((a, b) => b[0].length - a[0].length);
  return {
    name: "extkit-alias",
    setup(builder) {
      if (entries.length === 0) return;
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.path.includes("?")) return undefined;
        for (const [key, target] of entries) {
          if (args.path === key) {
            try {
              return { path: Bun.resolveSync(target, process.cwd()) };
            } catch {
              return { path: target };
            }
          }
          if (args.path.startsWith(`${key}/`) || (key === "~" && args.path.startsWith("~") && !args.path.startsWith("~~"))) {
            const rest = args.path.startsWith(`${key}/`) ? args.path.slice(key.length + 1) : args.path.slice(1);
            const sub = join(target, rest);
            const srcFallback = join(target, "src", rest);
            try {
              return { path: Bun.resolveSync(sub, process.cwd()) };
            } catch {
              try {
                return { path: Bun.resolveSync(srcFallback, process.cwd()) };
              } catch {
                return { path: existsSync(sub) || !existsSync(srcFallback) ? sub : srcFallback };
              }
            }
          }
        }
        return undefined;
      });
    },
  };
}

/**
 * Marks HTML `<script src="./foo.js">` / `<img src="/logo.png">` asset refs that exist in `public/` as external.
 */
export function createPublicPassthroughPlugin(publicDirs: string[]): BunPlugin {
  return {
    name: "extkit-public-passthrough",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer) return undefined;
        const isHtmlImporter = args.importer.endsWith(".html") || args.importer.endsWith(".htm");
        if (args.path.startsWith("./")) {
          const localCandidate = resolve(dirname(args.importer), args.path);
          if (existsSync(localCandidate)) return undefined;
          const rel = args.path.slice(2);
          for (const pub of publicDirs) {
            if (existsSync(join(pub, rel))) return { path: `/${rel}`, external: true };
          }
        } else if (isHtmlImporter && !args.path.startsWith(".") && !existsSync(args.path)) {
          const normPath = args.path.replaceAll("\\", "/");
          const normCwd = process.cwd().replaceAll("\\", "/").replace(/\/$/, "");
          for (const pub of publicDirs) {
            const normPubParent = dirname(pub).replaceAll("\\", "/").replace(/\/$/, "");
            let rel = normPath;
            if (rel.startsWith(`${normCwd}/`)) rel = rel.slice(normCwd.length + 1);
            else if (rel.startsWith(`${normPubParent}/`)) rel = rel.slice(normPubParent.length + 1);
            rel = rel.replace(/^([a-zA-Z]:)?\//, "");
            const base = rel.split("/").pop() ?? rel;
            if (existsSync(join(pub, rel))) return { path: `/${rel}`, external: true };
            if (existsSync(join(pub, base))) return { path: `/${base}`, external: true };
          }
        }
        return undefined;
      });
    },
  };
}

/**
 * Fallback resolver for bare package imports / CSS `url(@scope/pkg/...)` from monorepo
 * workspace files (`packages/*`) whose dependencies live in `rootDir/node_modules`.
 */
export function createMonorepoPackageFallbackPlugin(rootDir: string): BunPlugin {
  return {
    name: "extkit-monorepo-pkg-fallback",
    setup(builder) {
      builder.onResolve({ filter: /^[^./\\]|^\.\/@/ }, (args) => {
        if (args.path === "#imports" || args.path.startsWith("virtual:") || args.path.includes(":")) {
          return undefined;
        }
        const pkgSpecifier = args.path.startsWith("./") ? args.path.slice(2) : args.path;
        if (args.path.startsWith("./") && args.importer && existsSync(resolve(dirname(args.importer), args.path))) {
          return undefined;
        }
        try {
          if (args.importer && !args.path.startsWith("./")) {
            Bun.resolveSync(pkgSpecifier, dirname(args.importer));
            // Resolvable from importer: let Bun.build's native `target: "browser"` resolver handle it
            return undefined;
          }
        } catch {
          // fall through to rootDir
        }
        try {
          const r = Bun.resolveSync(pkgSpecifier, rootDir);
          return r.includes("/") || r.includes("\\") ? { path: r } : undefined;
        } catch {
          return undefined;
        }
      });
    },
  };
}

function resolveQueryTarget(
  clean: string,
  importer: string,
  rootDir?: string,
  alias?: Record<string, string>,
): string {
  if (alias) {
    const entries = Object.entries(alias).sort((a, b) => b[0].length - a[0].length);
    for (const [key, target] of entries) {
      if (clean === key || clean.startsWith(`${key}/`) || (key === "~" && clean.startsWith("~") && !clean.startsWith("~~"))) {
        const rest = clean === key ? "" : clean.startsWith(`${key}/`) ? clean.slice(key.length + 1) : clean.slice(1);
        const sub = rest ? join(target, rest) : target;
        const srcFallback = rest ? join(target, "src", rest) : target;
        try {
          return Bun.resolveSync(sub, dirname(importer));
        } catch {
          try {
            return Bun.resolveSync(srcFallback, dirname(importer));
          } catch {
            return existsSync(sub) || !existsSync(srcFallback) ? sub : srcFallback;
          }
        }
      }
    }
  }
  if (clean.startsWith(".") || clean.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(clean)) {
    try {
      return Bun.resolveSync(clean, dirname(importer));
    } catch {
      return resolve(dirname(importer), clean);
    }
  }
  try {
    return Bun.resolveSync(clean, dirname(importer));
  } catch {
    const start = rootDir ?? dirname(importer);
    try {
      return Bun.resolveSync(clean, start);
    } catch {
      let cur = resolve(start);
      for (let i = 0; i < 6; i++) {
        const cand = join(cur, "node_modules", clean);
        if (existsSync(cand)) return cand;
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      return resolve(dirname(importer), clean);
    }
  }
}

const BINARY_MIME: Record<string, string> = {
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

const EXT_FILE_RE =
  /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|ogg|pdf)$/i;
const EXT_ASSET_RE =
  /(\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|ogg|pdf)|\?url)$/i;
const EXT_URL_SUFFIX = "?ext-url";
const EXT_FILE_SUFFIX = "?ext-file";
const EXT_PUBLIC_NS = "extkit-public-url";

function findPublicAssetRel(cleanPath: string, rootDir?: string): string | undefined {
  if (!rootDir || !cleanPath.startsWith("/") || cleanPath.startsWith("//")) return undefined;
  const rel = cleanPath.slice(1);
  if (!rel) return undefined;
  for (const dir of [join(rootDir, "public"), join(rootDir, "src", "public"), join(rootDir, "assets")]) {
    if (existsSync(join(dir, rel))) return rel;
  }
  return undefined;
}

/**
 * Wraps static asset & `?url` imports in `with { type: "file" }` + `runtime.getURL(...)`
 * so `publicPath: "/"` resolves cleanly across content scripts, chunks, and service workers
 * without fragile post-build string rewriting. Also resolves root-absolute `/x.png`
 * public assets and `url:` / `data-url:` specifiers.
 */
export function createExtensionAssetsPlugin(
  rootDir?: string,
  usedPublicAssets?: Set<string>,
): BunPlugin {
  return {
    name: "extkit-extension-assets",
    setup(builder) {
      builder.onResolve({ filter: /^(data-url|url):/ }, (args) => {
        const prefix = args.path.startsWith("data-url:") ? "data-url:" : "url:";
        const rawSpec = args.path.slice(prefix.length);
        const pubRel = findPublicAssetRel(rawSpec, rootDir);
        if (pubRel) {
          usedPublicAssets?.add(pubRel);
          return { namespace: EXT_PUBLIC_NS, path: pubRel };
        }
        const resolved = resolveQueryTarget(rawSpec, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "ext-url", path: resolved + EXT_URL_SUFFIX };
      });

      builder.onResolve({ filter: EXT_ASSET_RE }, (args) => {
        if (
          args.importer.endsWith(".css") ||
          args.importer.endsWith(EXT_URL_SUFFIX) ||
          args.path.endsWith("?inline") ||
          args.path.endsWith("?raw") ||
          args.path.endsWith("?worker") ||
          args.path.endsWith("?script") ||
          args.path.endsWith("?script&module")
        ) {
          return undefined;
        }
        const clean = args.path.replace(/\?url$/, "");
        const pubRel = findPublicAssetRel(clean, rootDir);
        if (pubRel) {
          usedPublicAssets?.add(pubRel);
          return { namespace: EXT_PUBLIC_NS, path: pubRel };
        }
        const resolved = resolveQueryTarget(clean, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "ext-url", path: resolved + EXT_URL_SUFFIX };
      });

      builder.onLoad({ filter: /.*/, namespace: EXT_PUBLIC_NS }, (args) => ({
        loader: "js",
        contents: `export default (globalThis.browser ?? globalThis.chrome).runtime.getURL(${JSON.stringify(args.path)});\n`,
      }));

      builder.onResolve({ filter: /\?ext-file$/ }, (args) => {
        return { namespace: "ext-file", path: args.path.slice(0, -EXT_FILE_SUFFIX.length) };
      });

      builder.onLoad({ filter: /.*/, namespace: "ext-file" }, async (args) => {
        const bytes = await Bun.file(args.path).bytes();
        return { contents: bytes, loader: "file" };
      });

      builder.onLoad({ filter: /\?ext-url$/, namespace: "ext-url" }, (args) => {
        const realPath = args.path.slice(0, -EXT_URL_SUFFIX.length);
        // Bun's `with { type: "file" }` handles binary/asset extensions directly;
        // non-file-loader extensions (e.g. `.txt?url`) route through `ext-file` (`loader: "file"`).
        const importExpr = EXT_FILE_RE.test(realPath)
          ? `${JSON.stringify(realPath)} with { type: "file" }`
          : JSON.stringify(realPath + EXT_FILE_SUFFIX);
        return {
          loader: "js",
          contents: `import p from ${importExpr};
export default (globalThis.browser ?? globalThis.chrome).runtime.getURL(p.startsWith("/") ? p.slice(1) : p);
`,
        };
      });
    },
  };
}

/**
 * Inlines static assets, `?url`, `url:`, and `data-url:` imports as `data:` URIs in `world: "MAIN"`
 * content scripts, where `chrome.runtime.getURL` is unavailable.
 */
export function createMainWorldAssetsPlugin(rootDir?: string): BunPlugin {
  const resolvePublicAbs = (clean: string): string | undefined => {
    const rel = findPublicAssetRel(clean, rootDir);
    if (!rel || !rootDir) return undefined;
    for (const dir of [join(rootDir, "public"), join(rootDir, "src", "public"), join(rootDir, "assets")]) {
      const candidate = join(dir, rel);
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  };
  return {
    name: "extkit-main-world-assets",
    setup(builder) {
      builder.onResolve({ filter: /^(data-url|url):/ }, (args) => {
        const prefix = args.path.startsWith("data-url:") ? "data-url:" : "url:";
        const rawSpec = args.path.slice(prefix.length);
        const pubAbs = resolvePublicAbs(rawSpec);
        if (pubAbs) return { namespace: "extkit-main-asset", path: pubAbs };
        const resolved = resolveQueryTarget(rawSpec, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "extkit-main-asset", path: resolved };
      });
      builder.onResolve({ filter: EXT_ASSET_RE }, (args) => {
        if (
          args.importer.endsWith(".css") ||
          args.path.endsWith("?inline") ||
          args.path.endsWith("?raw") ||
          args.path.endsWith("?worker") ||
          args.path.endsWith("?script") ||
          args.path.endsWith("?script&module")
        ) {
          return undefined;
        }
        const clean = args.path.replace(/\?url$/, "");
        const pubAbs = resolvePublicAbs(clean);
        if (pubAbs) return { namespace: "extkit-main-asset", path: pubAbs };
        const resolved = resolveQueryTarget(clean, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "extkit-main-asset", path: resolved };
      });
      builder.onLoad({ filter: /.*/, namespace: "extkit-main-asset" }, async (args) => {
        const dot = args.path.lastIndexOf(".");
        const ext = dot !== -1 ? args.path.slice(dot).toLowerCase() : "";
        const mime = BINARY_MIME[ext] ?? "application/octet-stream";
        const bytes = await Bun.file(args.path).bytes();
        const b64 = Buffer.from(bytes).toString("base64");
        return {
          loader: "js",
          contents: `export default ${JSON.stringify(`data:${mime};base64,${b64}`)};`,
        };
      });
    },
  };
}

/**
 * Built-in `?inline`, `?raw`, `?url`, and `?worker` import modifier support for Vite-migrated extensions.
 * When `workerEntries` is provided, `?worker` emits extension-local `workers/*.js` URLs bundled by `build.ts`.
 */
export function createQueryImportsPlugin(
  workerEntries?: Map<string, string>,
  rootDir?: string,
  alias?: Record<string, string>,
  scriptEntries?: Map<string, { outName: string; isModule: boolean }>,
): BunPlugin {
  const inlineCache = new Map<string, { contents: string; loader: "js" }>();
  return {
    name: "extkit-query-imports",
    setup(builder) {
      builder.onResolve({ filter: /\?(inline|raw)$/ }, (args) => {
        const isInline = args.path.endsWith("?inline");
        const clean = args.path.replace(/\?(inline|raw)$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: isInline ? "extkit-inline" : "extkit-raw" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-raw" }, async (args) => {
        const text = await Bun.file(args.path).text();
        return {
          contents: `export default ${JSON.stringify(text)};`,
          loader: "js",
        };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-inline" }, async (args) => {
        const cached = inlineCache.get(args.path);
        if (cached) return cached;
        const dot = args.path.lastIndexOf(".");
        const ext = dot !== -1 ? args.path.slice(dot).toLowerCase() : "";
        const mime = BINARY_MIME[ext];
        let out: { contents: string; loader: "js" };
        if (mime) {
          const bytes = await Bun.file(args.path).bytes();
          const b64 = Buffer.from(bytes).toString("base64");
          out = {
            contents: `export default ${JSON.stringify(`data:${mime};base64,${b64}`)};`,
            loader: "js",
          };
        } else {
          const text = await Bun.file(args.path).text();
          out = {
            contents: `export default ${JSON.stringify(text)};`,
            loader: "js",
          };
        }
        inlineCache.set(args.path, out);
        return out;
      });

      builder.onResolve({ filter: /\?url$/ }, (args) => {
        const clean = args.path.replace(/\?url$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: "extkit-url" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-url" }, async (args) => {
        const bytes = await Bun.file(args.path).bytes();
        return {
          contents: bytes,
          loader: "file",
        };
      });

      builder.onResolve({ filter: /\?script(?:&module)?$/ }, (args) => {
        const isModule = args.path.endsWith("&module");
        const clean = args.path.replace(/\?script(?:&module)?$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: isModule ? "extkit-script-module" : "extkit-script" };
      });

      const loadScriptQuery = (args: { path: string; namespace: string }) => {
        const base = args.path
          .replaceAll("\\", "/")
          .split("/")
          .pop()!
          .replace(/\.[^.]+$/, "");
        const outName = `${base}-${Bun.hash(args.path).toString(36)}.js`;
        const isModule = args.namespace === "extkit-script-module";
        scriptEntries?.set(args.path, { outName, isModule });
        const relPath = `content-scripts/${outName}`;
        return {
          contents: `export default ${JSON.stringify(relPath)};\n`,
          loader: "js" as const,
        };
      };
      builder.onLoad({ filter: /.*/, namespace: "extkit-script" }, loadScriptQuery);
      builder.onLoad({ filter: /.*/, namespace: "extkit-script-module" }, loadScriptQuery);

      builder.onResolve({ filter: /\?(?:worker(?:&inline)?|inline&worker)$/ }, (args) => {
        const isInlineWorker = args.path.includes("inline");
        const clean = args.path.replace(/\?(?:worker(?:&inline)?|inline&worker)$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: isInlineWorker ? "extkit-worker-inline" : "extkit-worker" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-worker-inline" }, async (args) => {
        const source = await Bun.file(args.path).text();
        const loader = args.path.endsWith(".ts") || args.path.endsWith(".mts") ? "ts" : "js";
        const code = new Bun.Transpiler({ loader }).transformSync(source);
        return {
          contents: `const BaseWorker = globalThis.Worker ?? class {};
export default class ExtkitInlineWorker extends BaseWorker {
  constructor(options) {
    const blob = new Blob([${JSON.stringify(code)}], { type: "application/javascript" });
    super(URL.createObjectURL(blob), options);
  }
}
`,
          loader: "js",
        };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-worker" }, async (args) => {
        if (workerEntries) {
          const base = args.path
            .replaceAll("\\", "/")
            .split("/")
            .pop()!
            .replace(/\.[^.]+$/, "");
          const outName = `${base}-${Bun.hash(args.path).toString(36)}.js`;
          workerEntries.set(args.path, outName);
          const relUrl = `workers/${outName}`;
          return {
            contents: `const BaseWorker = globalThis.Worker ?? class {};
export default class ExtkitWorker extends BaseWorker {
  constructor(options) {
    const api = globalThis.browser ?? globalThis.chrome;
    super(api.runtime.getURL(${JSON.stringify(relUrl)}), options);
  }
}
`,
            loader: "js",
          };
        }

        const source = await Bun.file(args.path).text();
        const loader = args.path.endsWith(".ts") || args.path.endsWith(".mts") ? "ts" : "js";
        const workerCode =
          loader === "ts" ? new Bun.Transpiler({ loader: "ts" }).transformSync(source) : source;
        return {
          contents: `const BaseWorker = globalThis.Worker ?? class {};
export default class ExtkitWorker extends BaseWorker {
  constructor(options) {
    const blob = new Blob([${JSON.stringify(workerCode)}], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    super(url, options);
  }
}
`,
          loader: "js",
        };
      });
    },
  };
}
