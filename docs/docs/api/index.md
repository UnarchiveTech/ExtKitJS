# API Reference

Complete reference for `bunext` v1.0.0 CLI commands ([`src/cli.ts`](../../src/cli.ts)) and TypeScript package exports (`bunext`, `bunext/client`, `bunext/react`, `bunext/frameworks`).

## CLI Commands

| Command | Flags | Description |
| :--- | :--- | :--- |
| `bunext init [dir]` | `--template, -t <vanilla-ts\|react-ts\|vue-ts\|svelte-ts\|solid-ts\|webmcp>` | Scaffold a new `bunext` extension project |
| `bunext dev [dir]` | `--browser, -b`, `--mv <2\|3>`, `--port, -p`, `--open, -o` | Start watch build + WebSocket reload/CSS hot-swap server |
| `bunext build [dir]` | `--browser, -b`, `--mv <2\|3>`, `--all`, `--matrix`, `--analyze` | Build production extension bundle(s) + `manifest.json` |
| `bunext pack [dir]` | `--browser, -b`, `--mv <2\|3>`, `--zip <path>` | Build and archive into `.zip` or `.xpi` (blocks `key.pem`/`.env*`) |
| `bunext publish` | `--target <chrome\|firefox\|edge>`, `--zip <path>`, `--channel`, `--poll`, `--dry-run` | Upload packaged archive using env credentials |
| `bunext test [args...]` | Any `bun test` flags | Run `bun test` with `BUNEXT_ROOT_DIR` configured |
| `bunext audit [dir]` | `--browser, -b`, `--mv <2\|3>`, `--prev <manifest>`, `--strict`, `--baseline` | Audit permissions, locale parity, manifest schema, and CSP blockers |
| `bunext prepare [dir]` | `--browser, -b`, `--mv <2\|3>` | Generate `.bunext/types/imports.d.ts` (including `I18nMessageKey`) |
| `bunext mcp [dir]` | `--browser, -b`, `--mv <2\|3>`, `--serve` | Inspect WebMCP tools or run MCP stdio server (`--serve`) |
| `bunext check [dir]` | — | Scan an existing WXT repo (including monorepos) for migration blockers |
| `bunext migrate [dir]` | `--from <wxt\|plasmo\|extension>`, `--dry-run` | Auto-detect or migrate a WXT, Plasmo, or Extension.js project |
| `bunext version` | `--version`, `-v` | Print current `bunext` version |

---

## `bunext` (Main Exports)

Imported from `"bunext"` ([`src/index.ts`](../../src/index.ts)):

### Configuration & Build Pipeline
- `defineConfig(config: BunextConfig): BunextConfig`
- `defineBunextModule(mod: BunextModule): BunextModule`
- `loadConfig(rootDir?: string, overrides?: LoadConfigOverrides): Promise<ResolvedBunextConfig>`
- `buildExtension(rootDir?: string, options?: BuildOptions): Promise<BuildResult>`
- `startDevServer(rootDir?: string, options?: DevOptions): Promise<DevServerHandle>`
- `classifyDevChange(changedFile?: string): DevModeChange`
- `discoverEntrypoints(entrypointsDir: string): Promise<DiscoveredEntrypoint[]>`
- `prepareProject(rootDir?: string, options?: LoadConfigOverrides)`
- `zipDirectory(sourceDir: string, outPath: string): Promise<string>`
- `publishExtension(options)`
- `convertSafariExtension(options)`
- `ContentSecurityPolicy`

### Auditing, Migration & Testing
- `auditExtension(rootDir?: string, options?: AuditOptions): Promise<AuditReport>`
- `checkWxtProject(rootDir?: string)`
- `detectSourceFramework(rootDir?: string): FrameworkDetectionResult`
- `isPlasmoProject(rootDir: string): boolean`
- `discoverPlasmoEntrypoints(rootDir: string): Promise<DiscoveredEntrypoint[]>`
- `migratePlasmoProject(rootDir?: string, options?: { dryRun?: boolean })`
- `isExtensionJsProject(rootDir: string): boolean`
- `migrateExtensionJsProject(rootDir?: string, options?: { dryRun?: boolean })`
- `inspectAgentTools(srcDir: string)`
- `handleMcpRequest`, `startMcpServer`
- `findBrowserExecutable(browser: BrowserTarget)`
- `launchExtensionBrowser(rootDir: string, outDir: string, browser?: BrowserTarget, devReloadPort?: number)`
- `runExtension(rootDir?: string, options?: { browser?: BrowserTarget; manifestVersion?: 2 | 3 })`
- `WebDriverBiDiClient`
- `createExtensionTestContext(rootDir?: string, options?: BuildOptions): Promise<ExtensionTestContext>`
- `createFakeStorage(): FakeStorageArea`
- `createFakeBrowserApi(extensionId?: string): FakeBrowserApi`

### BunPlugins & Vite Compatibility
- `createAutoImportsPlugin()`
- `createJsoncPlugin()`
- `createQueryImportsPlugin(workerEntries?: Map<string, string>, rootDir?: string)`
- `fromVitePlugin(vitePlugin)`
- `fromUnplugin(unpluginFactory, options?)`
- `createRpcPlugin(context: "background" | "client")`
- `vuePlugin`, `sveltePlugin`, `tailwindPlugin`, `solidPlugin`, `unocssPlugin`

### Key Types (`bunext`)
- `BrowserTarget = "chrome" | "firefox" | "firefox-android" | "safari"`
- `ManifestVersion = 2 | 3`
- `BuildMode = "development" | "production"`
- `BundlerBackend = "bun" | "vite"`
- `EntrypointKind = "background" | "content" | "popup" | "options" | "sidepanel" | "newtab" | "devtools" | "sandbox" | "offscreen" | "dnr" | "unlisted"`
- `BunextConfig`, `ResolvedBunextConfig`, `BunextHooks`, `BunextModule`, `PerformanceBudgetsConfig`, `ManifestEnv`, `DiscoveredEntrypoint`, `BuildResult`, `BuildSessionCache`, `DevServerHandle`, `DevModeChange`, `RpcPortChannel`

---

## `bunext/client` Exports

Browser-safe runtime helpers exported from `"bunext/client"` (and re-exported via `#imports`):

- **Entrypoints & UI**: `defineBackground`, `defineContentScript`, `defineUnlistedScript`, `injectScript`, `createContentScriptContext`, `createShadowRootUi`, `registerRuntimeContentScript`, `splitShadowRootCss`
- **Net & App Config**: `defineNetRules`, `defineAppConfig`, `useAppConfig`
- **Offscreen, UserScripts & SidePanel**: `ensureOffscreenDocument`, `registerUserScript`, `executeUserScript`, `openSidePanel`
- **W3C WebMCP**: `defineAgentTool`, `getAgentTools`, `executeAgentTool`, `unregisterAgentTool`, `provideAgentContext`, `clearAgentContext`
- **RPC**: `registerRpcService`, `createRpcClient`, `registerMainWorldRpcRelay`, `createMainWorldRpcClient`, `registerRpcPort`, `createRpcPortClient`
- **Platform APIs**: `storage`, `browser`, `i18n`
- **Types**: `BackgroundDefinition`, `ContentScriptContext`, `ContentScriptDefinition`, `UnlistedScriptDefinition`, `InjectScriptOptions`, `ShadowRootUiOptions`, `ShadowRootUi`, `RuntimeContentScriptOptions`, `DeclarativeNetRule`, `OffscreenDocumentOptions`, `UserScriptOptions`, `ExecuteUserScriptOptions`, `OpenSidePanelOptions`, `AgentToolAnnotations`, `AgentToolDefinition`, `ModelContextClient`, `WebModelContext`

---

## `bunext/react` Exports

- `useStorage<T>(itemOrKey: StorageItem<T> | string, initialValue?: T): [T | undefined, (value: T | ((prev: T | undefined) => T)) => Promise<void>, () => Promise<void>]`

---

## `bunext/frameworks` Exports

Framework `BunPlugin` adapters exported from `"bunext/frameworks"`:

- `vuePlugin(rootDir?: string): BunPlugin`
- `sveltePlugin(rootDir?: string): BunPlugin`
- `tailwindPlugin(rootDir?: string): BunPlugin`
- `solidPlugin(rootDir?: string): BunPlugin`
- `unocssPlugin(rootDir?: string): BunPlugin`
