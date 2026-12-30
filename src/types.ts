export type BrowserTarget = "chrome" | "firefox" | "firefox-android" | "safari" | "edge" | "opera" | "ladybird";
export type ManifestVersion = 2 | 3;
export type BuildMode = "development" | "production";
export type BundlerBackend = "bun" | "vite";
/** Who minifies the finished JavaScript: Bun alone, or Bun and then Oxc as a second pass. */
export type MinifierBackend = "bun" | "oxc";
export type BuildPassKind = "background" | "html" | "content" | "unlisted" | "worker" | "script";
export type ExtkitPlugin = import("bun").BunPlugin & { passes?: BuildPassKind[] };

export interface ManifestEnv {
  browser: BrowserTarget;
  manifestVersion: ManifestVersion;
  mode: BuildMode;
  /** "serve" while `extkit dev` runs, "build" otherwise: the same values WXT passes, so a migrated manifest function keeps working. */
  command?: "build" | "serve";
  vendorVersion?: string | undefined;
  /** The app being built, in a project with `apps`. */
  app?: string | undefined;
}

/**
 * A reusable piece of build configuration. `setup` runs once, in the order listed in `modules`, after the config is
 * resolved and before any hook runs; it changes `config` (see the helpers in `extkitjs/modules`).
 */
export interface ExtkitModule {
  /** Unique name, used in error messages. A published module uses its package name. */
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
  port?: number | undefined;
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
  binary?: string | undefined;
  appName?: string;
  bundleId?: string;
  developmentTeam?: string | undefined;
  appIcon?: string | undefined;
  macOsOnly?: boolean | undefined;
  forceRegenerate?: boolean | undefined;
  /** Where `extkit safari` writes the Xcode project. Defaults to `.extkit/safari` (git-ignored). */
  projectLocation?: string;
}

export interface ExtkitLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

export interface ExtkitContext {
  /** In `build:publicAssets` and `build:manifestGenerated`, `config.outDir` is the folder being written. */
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
  filterEntrypoints?: string[] | undefined;
  /** Output directory template, e.g. "{{browser}}-mv{{manifestVersion}}" */
  outDirTemplate?: string;
  /** Output directory (default: "dist/<browser>-mv<mv>"). Takes {{browser}}, {{manifestVersion}} and {{mode}}. */
  outDir?: string;
  /** Target browser (default: "chrome") */
  browser?: BrowserTarget | undefined;
  /** Multi-target build matrix (e.g. `["chrome-mv3", "firefox-mv2", "edge-mv3"]`) */
  targets?: string[];
  /** Target browser version (e.g. "120" or "128") */
  vendorVersion?: string | undefined;
  /** Manifest version (default: 3) */
  manifestVersion?: ManifestVersion | undefined;
  /** Glob patterns to ignore when copying public/ assets */
  copyIgnore?: string[] | undefined;
  /** Glob patterns to ignore when discovering entrypoints */
  compileIgnore?: string[] | undefined;
  /** Bundler backend (`"bun"` default, or `"vite"` escape hatch for Vite-only plugins) */
  bundler?: BundlerBackend;
  /** Enable Bun's native React Compiler in `Bun.build()` */
  reactCompiler?: boolean;
  /** Emit COOP/COEP headers in manifest.json for SharedArrayBuffer / multi-threaded `.wasm` */
  crossOriginIsolated?: boolean;
  /** Minify production JS/CSS outputs (default: `true` in production mode) */
  minify?: boolean;
  /**
   * `"oxc"` runs Oxc's minifier over the JavaScript after Bun has minified it: about 3% smaller (5% gzipped) for about
   * 0.4 s on a 4.7 MB output. It also removes `if (DEV)` branches on an imported constant, which Bun's minifier keeps
   * (oven-sh/bun#49454). Needs `oxc-minify` in the project (`bun add -d oxc-minify`). Skipped when `sourcemap` is on.
   * (default: `"bun"`)
   */
  minifier?: MinifierBackend;
  /** Strip `console.*` calls in production builds (default: `false`) */
  dropConsole?: boolean | undefined;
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
  /**
   * How the MV3 background is built. By default it is a classic script (an IIFE, like WXT), which starts faster than an ES
   * module, and becomes a module only when it has to (top-level await, `import()`, or a plugin that needs it).
   * "module" always builds a module and writes `"type": "module"`; "classic" always builds a classic script and fails if it cannot.
   */
  background?: { type?: "module" | "classic" };
  /** Keep the build before this one as "<outDir>-backup" (for example "dist/chrome-mv3-backup"). Off by default; one build back. */
  keepPreviousBuild?: boolean;
  /** Performance byte budgets for production builds (skipped in dev mode) */
  performance?: { budgets?: PerformanceBudgetsConfig };
  /** Store and cross-browser checks that run after every build (see `ChecksConfig`). */
  checks?: ChecksConfig;
  /**
   * Several extensions from one codebase: `src/shared/` is what they share, `src/apps/<name>/` what one has of its own (`entrypoints/`, `public/`,
   * `manifest.json`). Build one with `extkit build --app <name>`. An entrypoint of the app replaces the shared one of the same name.
   */
  apps?: import("./build/apps").AppsConfig;
  /** Dependencies that `extkit bundle` packs into the Firefox source archive (`downloaded-packages/*.tgz`, used through `overrides`), for private or workspace packages a reviewer cannot install. */
  sourcePackages?: string[];
  /** Runner options (`webExt` parity with WXT) */
  webExt?: WebExtConfig | undefined;
  /** Dev server configuration (`host`, `port`, `https`, `origin`) */
  dev?: { server?: DevServerConfig };
  /** Auto-import directories (`imports.dirs`) */
  imports?: { dirs?: string[] };
  /** Suppress non-fatal framework warnings */
  suppressWarnings?: boolean;
  /**
   * Pages allowed to load unlisted scripts (`*.unlisted.ts`) from the extension, as `web_accessible_resources`
   * match patterns. Defaults to `["<all_urls>"]`, which lets every website load them. Narrow it to the sites that
   * actually call `injectScript()`. Ignored when `manifest.web_accessible_resources` is set.
   */
  unlistedMatches?: string[];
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
  companionExtensions?: string[] | undefined;
  /** Custom logger overrides */
  logger?: Partial<ExtkitLogger>;
  /** Enable verbose debug logging */
  debug?: boolean | undefined;
  /** Partial manifest.json overrides (object or dynamic `(env) => manifest` function) */
  manifest?: Record<string, unknown> | ((env: ManifestEnv) => Record<string, unknown>);
}

export interface ResolvedExtkitConfig {
  /** `"development"` for `extkit dev`, otherwise `"production"` (or what `--mode` set). */
  mode: BuildMode;
  rootDir: string;
  srcDir: string;
  publicDir: string;
  entrypointsDir: string;
  filterEntrypoints?: string[] | undefined;
  outDir: string;
  browser: BrowserTarget;
  targets?: string[];
  vendorVersion?: string | undefined;
  manifestVersion: ManifestVersion;
  copyIgnore: string[];
  compileIgnore: string[];
  bundler: BundlerBackend;
  reactCompiler: boolean;
  crossOriginIsolated: boolean;
  minify: boolean;
  minifier: MinifierBackend;
  dropConsole: boolean;
  sourcemap: "linked" | "inline" | "none";
  external: string[];
  plugins: ExtkitPlugin[];
  hooks: ExtkitHooks;
  alias: Record<string, string>;
  i18n?: { localesDir?: string; pruneUnused?: boolean };
  background?: { type?: "module" | "classic" };
  keepPreviousBuild?: boolean;
  performance?: { budgets?: PerformanceBudgetsConfig };
  checks?: ChecksConfig;
  sourcePackages?: string[];
  /** The app being built (see `apps`). */
  app?: import("./build/apps").ResolvedApp;
  /** The apps of the project (see `apps`). */
  appNames?: string[];
  webExt?: WebExtConfig | undefined;
  dev?: { server?: DevServerConfig };
  imports?: { dirs?: string[] };
  suppressWarnings?: boolean;
  unlistedMatches?: string[];
  define?: Record<string, unknown>;
  polyfill?: boolean;
  folders?: FoldersConfig;
  hashContentScripts?: boolean;
  logLevel?: LogLevel;
  logFormat?: LogFormat;
  safari?: SafariConfig;
  companionExtensions?: string[] | undefined;
  logger?: Partial<ExtkitLogger>;
  debug?: boolean | undefined;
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
  matches?: string[] | undefined;
  excludeMatches?: string[];
  includeGlobs?: string[];
  matchAboutBlank?: boolean;
  matchOriginAsFallback?: boolean;
  runAt?: "document_start" | "document_end" | "document_idle" | undefined;
  allFrames?: boolean | undefined;
  world?: "ISOLATED" | "MAIN" | undefined;
  registration?: "manifest" | "runtime" | undefined;
  cssInjectionMode?: "manifest" | "ui" | "manual" | undefined;
  format?: "iife" | "esm" | undefined;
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
  /** Time spent in the second minify pass (`minifier: "oxc"`); absent when it did not run. */
  minifyMs?: number;
  /** Time spent in the build-time store and cross-browser checks. */
  checksMs?: number;
  passes: Record<string, number>;
  skippedPasses: string[];
  /** Passes known to import a changed file (set only when an earlier build had cached them). */
  affectedPasses?: string[];
}

/** What `extkit build` does with the store and cross-browser checks. */
export interface ChecksConfig {
  /** `warn` (default) prints findings; `error` also fails the build on an error-level finding; `off` skips the checks. */
  level?: "off" | "warn" | "error";
  /** Finding codes to leave out, for example `["UNUSED_PERMISSION"]`. */
  ignore?: string[];
  /**
   * Codes that fail a production build even when `level` is "warn". Default `["MISSING_PERMISSION"]`: an API call
   * without its permission fails at runtime, so the build stops and says how to fix it. Use `[]` to turn that off.
   */
  failOn?: string[];
  /** Content script size in KB above which `LARGE_CONTENT_SCRIPT` is raised. Default 100. */
  contentScriptKb?: number;
  /** Background script size in KB above which `LARGE_BACKGROUND` is raised. Default 300. */
  backgroundKb?: number;
  /** JavaScript one extension page loads, in KB, above which `LARGE_PAGE` is raised. Default 500. */
  pageKb?: number;
  /** Also show `info` findings (hidden by default). */
  showInfo?: boolean;
}

/** One result of the build-time checks: what is wrong, the rule it comes from, and how to fix it. */
export interface BuildFinding {
  level: "error" | "warn" | "info";
  code: string;
  message: string;
  file?: string;
  rule?: string;
  fix?: string;
}

export interface BuildResult {
  browser: BrowserTarget;
  outDir: string;
  manifestPath: string;
  entrypoints: DiscoveredEntrypoint[];
  outputs: string[];
  durationMs: number;
  /** What changed compared with the build before this one (production builds only; absent for a first build). */
  sincePrevious?: import("./build/build-info").BuildChange | undefined;
  /** How the background was built: "classic", or "module (why)". Absent when there is no background. */
  background?: string | undefined;
  pluginReport?: BuildPluginPassReport[] | undefined;
  stageTimings?: BuildStageTimings;
  permissionSources?: Record<string, string[]> | undefined;
  /** Findings of the build-time checks for this target (empty when clean or switched off). */
  findings?: BuildFinding[];
  /** Set when the checks were deferred (`deferChecks`): settles with the findings once they have run and printed. */
  checksDone?: Promise<BuildFinding[]>;
}
