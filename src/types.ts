export type BrowserTarget = "chrome" | "firefox" | "firefox-android" | "safari" | "edge" | "opera";
export type ManifestVersion = 2 | 3;
export type BuildMode = "development" | "production";
export type BundlerBackend = "bun" | "vite";

export interface ManifestEnv {
  browser: BrowserTarget;
  manifestVersion: ManifestVersion;
  mode: BuildMode;
  vendorVersion?: string;
}

export interface BunextModule {
  name: string;
  setup: (config: ResolvedBunextConfig) => void | Promise<void>;
}

export interface BunextHooks {
  "build:before"?: (config: ResolvedBunextConfig) => void | Promise<void>;
  "build:manifestGenerated"?: (
    manifest: Record<string, unknown>,
    config: ResolvedBunextConfig,
  ) => void | Promise<void>;
  "build:done"?: (result: BuildResult) => void | Promise<void>;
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

export interface BunextConfig {
  /** Source directory containing `entrypoints/` (default: ".") */
  srcDir?: string;
  /** Output directory (default: "dist/<browser>-mv<mv>") */
  outDir?: string;
  /** Target browser (default: "chrome") */
  browser?: BrowserTarget;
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
  plugins?: import("bun").BunPlugin[];
  /** Composable Bunext modules (`defineBunextModule`) */
  modules?: BunextModule[];
  /** Lifecycle hooks (`build:before`, `build:manifestGenerated`, `build:done`) */
  hooks?: BunextHooks;
  /** Module path aliases (resolved relative to `rootDir`) */
  alias?: Record<string, string>;
  /** i18n options (e.g., custom `localesDir` or `pruneUnused` dead key pruning) */
  i18n?: { localesDir?: string; pruneUnused?: boolean };
  /** Performance byte budgets for production builds (skipped in dev mode) */
  performance?: { budgets?: PerformanceBudgetsConfig };
  /** Partial manifest.json overrides (object or dynamic `(env) => manifest` function) */
  manifest?: Record<string, unknown> | ((env: ManifestEnv) => Record<string, unknown>);
}

export interface ResolvedBunextConfig {
  rootDir: string;
  srcDir: string;
  entrypointsDir: string;
  outDir: string;
  browser: BrowserTarget;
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
  plugins: import("bun").BunPlugin[];
  hooks: BunextHooks;
  alias: Record<string, string>;
  i18n?: { localesDir?: string; pruneUnused?: boolean };
  performance?: { budgets?: PerformanceBudgetsConfig };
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
