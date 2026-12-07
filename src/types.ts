export type BrowserTarget = "chrome" | "firefox" | "firefox-android" | "safari" | "edge" | "opera";
export type ManifestVersion = 2 | 3;
export type BuildMode = "development" | "production";
export type BundlerBackend = "bun" | "vite";
export type BuildPassKind = "background" | "html" | "content" | "unlisted" | "worker" | "script";
export type ExtkitPlugin = import("bun").BunPlugin & { passes?: BuildPassKind[] };

export interface ManifestEnv {
  browser: BrowserTarget;
  manifestVersion: ManifestVersion;
  mode: BuildMode;
  vendorVersion?: string;
}

export interface ExtkitModule {
  name: string;
  setup: (config: ResolvedExtkitConfig) => void | Promise<void>;
}

export interface WebExtConfig {
  disabled?: boolean;
  binaries?: Partial<Record<BrowserTarget, string>>;
  chromiumProfile?: string;
  firefoxProfile?: string;
  chromiumArgs?: string[];
  firefoxPrefs?: Record<string, string | number | boolean>;
  startUrls?: string[];
  keepProfileChanges?: boolean;
  openConsole?: boolean;
  openDevtools?: boolean;
}

export interface DevServerConfig {
  host?: string;
  port?: number;
  https?: boolean | { cert: string; key: string };
  origin?: string;
}

export type LogLevel = "silent" | "error" | "warn" | "info" | "debug";
export type LogFormat = "pretty" | "json" | "ndjson";

export interface FoldersConfig {
  scripts?: string;
  pages?: string;
  public?: string;
}

export interface SafariConfig {
  binary?: string;
  appName?: string;
  bundleId?: string;
  developmentTeam?: string;
  appIcon?: string;
  macOsOnly?: boolean;
  forceRegenerate?: boolean;
}

export interface ExtkitLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

export interface ExtkitContext {
  config: ResolvedExtkitConfig;
  logger: ExtkitLogger;
  reloadExtension?: () => Promise<void> | void;
  reloadPage?: (path?: string) => Promise<void> | void;
  reloadContentScript?: (payload?: unknown) => Promise<void> | void;
  restart?: () => Promise<void> | void;
  server?: { port: number; host: string; origin: string; stop: () => void };
}

export interface ExtkitHooks {
  "config:resolved"?: (extkit: ExtkitContext) => void | Promise<void>;
  "entrypoints:found"?: (
    extkit: ExtkitContext,
    entrypoints: DiscoveredEntrypoint[],
  ) => void | Promise<void>;
  "entrypoints:resolved"?: (
    extkit: ExtkitContext,
    entrypoints: DiscoveredEntrypoint[],
  ) => void | Promise<void>;
  "prepare:types"?: (extkit: ExtkitContext) => void | Promise<void>;
  "build:before"?: (config: ResolvedExtkitConfig, extkit?: ExtkitContext) => void | Promise<void>;
  "build:manifestGenerated"?: (
    manifest: Record<string, unknown>,
    config: ResolvedExtkitConfig,
    extkit?: ExtkitContext,
  ) => void | Promise<void>;
  "build:publicAssets"?: (extkit: ExtkitContext, files: string[]) => void | Promise<void>;
  "build:done"?: (result: BuildResult, extkit?: ExtkitContext) => void | Promise<void>;
  "server:created"?: (extkit: ExtkitContext) => void | Promise<void>;
  "server:started"?: (extkit: ExtkitContext) => void | Promise<void>;
  "server:closed"?: (extkit: ExtkitContext) => void | Promise<void>;
}

export interface PerformanceBudgetsConfig {
  /** Max bytes per category (`background`, `content-script`, `page`, `wasm`, `total`) */
  background?: number;
  "content-script"?: number;
  page?: number;
  wasm?: number;
  total?: number;
  ignore?: string[];
  onExceed?: "warn" | "error";
}

export interface ExtkitConfig {
  /** Source directory containing `entrypoints/` (default: ".") */
  srcDir?: string;
  /** Public assets directory (default: "public" or "<srcDir>/public") */
  publicDir?: string;
  /** Entrypoints directory override (default: "<srcDir>/entrypoints") */
  entrypointsDir?: string;
  /** Filter entrypoints by name/stem during discovery */
  filterEntrypoints?: string[];
  /** Output directory template, e.g. "{{browser}}-mv{{manifestVersion}}" */
  outDirTemplate?: string;
  /** Output directory (default: "dist/<browser>-mv<mv>") */
  outDir?: string;
  /** Target browser (default: "chrome") */
  browser?: BrowserTarget;
  /** Multi-target build matrix (e.g. `["chrome-mv3", "firefox-mv2", "edge-mv3"]`) */
  targets?: string[];
  /** Target browser version (e.g. "120" or "128") */
  vendorVersion?: string;
  /** Manifest version (default: 3) */
  manifestVersion?: ManifestVersion;
  /** Glob patterns to ignore when copying public/ assets */
  copyIgnore?: string[];
  /** Glob patterns to ignore when discovering entrypoints */
  compileIgnore?: string[];
  /** Bundler backend (`"bun"` default, or `"vite"` escape hatch for Vite-only plugins) */
  bundler?: BundlerBackend;
  /** Enable Bun's native React Compiler in `Bun.build()` */
  reactCompiler?: boolean;
  /** Emit COOP/COEP headers in manifest.json for SharedArrayBuffer / multi-threaded `.wasm` */
  crossOriginIsolated?: boolean;
  /** Minify production JS/CSS outputs (default: `true` in production mode) */
  minify?: boolean;
  /** Strip `console.*` calls in production builds (default: `false`) */
  dropConsole?: boolean;
  /** Sourcemap mode for Bun.build() (default: `"none"`) */
  sourcemap?: "linked" | "inline" | "none";
  /** External module specifiers to exclude from bundling */
  external?: string[];
  /** Additional BunPlugin / unplugin/bun plugins passed to `Bun.build()` */
  plugins?: ExtkitPlugin[];
  /** Composable Extkit modules (`defineExtkitModule`) */
  modules?: ExtkitModule[];
  /** Lifecycle hooks (`build:before`, `build:manifestGenerated`, `build:done`) */
  hooks?: ExtkitHooks;
  /** Module path aliases (resolved relative to `rootDir`) */
  alias?: Record<string, string>;
  /** i18n options (e.g., custom `localesDir` or `pruneUnused` dead key pruning) */
  i18n?: { localesDir?: string; pruneUnused?: boolean };
  /** Performance byte budgets for production builds (skipped in dev mode) */
  performance?: { budgets?: PerformanceBudgetsConfig };
  /** Runner options (`webExt` parity with WXT) */
  webExt?: WebExtConfig;
  /** Dev server configuration (`host`, `port`, `https`, `origin`) */
  dev?: { server?: DevServerConfig };
  /** Auto-import directories (`imports.dirs`) */
  imports?: { dirs?: string[] };
  /** Suppress non-fatal framework warnings */
  suppressWarnings?: boolean;
  /** Compile-time global constant replacements (`define`) */
  define?: Record<string, unknown>;
  /** Inject Promise-based `globalThis.browser` polyfill into entrypoints */
  polyfill?: boolean;
  /** Declarative folder remapping (`scripts`, `pages`, `public`) */
  folders?: FoldersConfig;
  /** Emit content-hashed filenames for content scripts */
  hashContentScripts?: boolean;
  /** Structured logging level */
  logLevel?: LogLevel;
  /** Structured logging output format */
  logFormat?: LogFormat;
  /** Safari converter/app wrapper configuration */
  safari?: SafariConfig;
  /** Additional unpacked extension paths to auto-load in dev profiles */
  companionExtensions?: string[];
  /** Custom logger overrides */
  logger?: Partial<ExtkitLogger>;
  /** Enable verbose debug logging */
  debug?: boolean;
  /** Partial manifest.json overrides (object or dynamic `(env) => manifest` function) */
  manifest?: Record<string, unknown> | ((env: ManifestEnv) => Record<string, unknown>);
}

export interface ResolvedExtkitConfig {
  rootDir: string;
  srcDir: string;
  publicDir: string;
  entrypointsDir: string;
  filterEntrypoints?: string[];
  outDir: string;
  browser: BrowserTarget;
  targets?: string[];
  vendorVersion?: string;
  manifestVersion: ManifestVersion;
  copyIgnore: string[];
  compileIgnore: string[];
  bundler: BundlerBackend;
  reactCompiler: boolean;
  crossOriginIsolated: boolean;
  minify: boolean;
  dropConsole: boolean;
  sourcemap: "linked" | "inline" | "none";
  external: string[];
  plugins: ExtkitPlugin[];
  hooks: ExtkitHooks;
  alias: Record<string, string>;
  i18n?: { localesDir?: string; pruneUnused?: boolean };
  performance?: { budgets?: PerformanceBudgetsConfig };
  webExt?: WebExtConfig;
  dev?: { server?: DevServerConfig };
  imports?: { dirs?: string[] };
  suppressWarnings?: boolean;
  define?: Record<string, unknown>;
  polyfill?: boolean;
  folders?: FoldersConfig;
  hashContentScripts?: boolean;
  logLevel?: LogLevel;
  logFormat?: LogFormat;
  safari?: SafariConfig;
  companionExtensions?: string[];
  logger?: Partial<ExtkitLogger>;
  debug?: boolean;
  manifest: Record<string, unknown>;
}

export type EntrypointKind =
  | "background"
  | "content"
  | "popup"
  | "options"
  | "sidepanel"
  | "newtab"
  | "devtools"
  | "sandbox"
  | "offscreen"
  | "dnr"
  | "unlisted";

export interface DiscoveredEntrypoint {
  kind: EntrypointKind;
  name: string;
  inputPath: string;
  isHtml: boolean;
  /** Extracted content script options if applicable */
  matches?: string[];
  excludeMatches?: string[];
  includeGlobs?: string[];
  matchAboutBlank?: boolean;
  matchOriginAsFallback?: boolean;
  runAt?: "document_start" | "document_end" | "document_idle";
  allFrames?: boolean;
  world?: "ISOLATED" | "MAIN";
  registration?: "manifest" | "runtime";
  cssInjectionMode?: "manifest" | "ui" | "manual";
  format?: "iife" | "esm";
}

export interface BuildPluginPassReport {
  pass: string;
  backend: BundlerBackend;
  plugins: string[];
}

export interface BuildStageTimings {
  configMs: number;
  discoverMs: number;
  passesMs: number;
  assetsAndIconsMs: number;
  manifestMs: number;
  swapMs: number;
  passes: Record<string, number>;
  skippedPasses: string[];
}

export interface BuildResult {
  browser: BrowserTarget;
  outDir: string;
  manifestPath: string;
  entrypoints: DiscoveredEntrypoint[];
  outputs: string[];
  durationMs: number;
  pluginReport?: BuildPluginPassReport[];
  stageTimings?: BuildStageTimings;
  permissionSources?: Record<string, string[]>;
}
