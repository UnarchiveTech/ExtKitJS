# API Reference

Complete reference for the `extkit` CLI ([`src/cli.ts`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/src/cli.ts)) and the TypeScript exports of the `extkitjs` package: `extkitjs`, `extkitjs/client`, `extkitjs/react`, `extkitjs/storage`, `extkitjs/testing`, `extkitjs/frameworks`, and `extkitjs/svelte-test`.

## CLI Commands

This is the full list. The most used commands have their own pages with examples: [Command Line](/cli/).

Every command accepts `--browser, -b <chrome\|firefox\|firefox-android\|safari\|edge\|opera>` and `--mv <2\|3>`; `--json` switches machine-readable output where a command supports it. `--debug` and `--mode` are read by `build` only.

### Scaffold, build & ship

| Command | Flags | Description |
| :--- | :--- | :--- |
| `extkit init [dir]` | `--template, -t <vanilla-ts\|react-ts\|vue-ts\|svelte-ts\|solid-ts\|webmcp\|workflow>`, `--native-host`, `--target huawei-desktop`, `--force, -f`, `--json` | Scaffold a project; opens an interactive wizard on a TTY when no `--template` is given |
| `extkit dev [dir]` | `--browser`, `--mv`, `--port, -p`, `--open, -o [popup\|options\|sidepanel\|newtab\|devtools\|sandbox]`, `--device [id]`, `--save`, `--drop-console`, `--vendor-version`, `--copy-ignore`, `--compile-ignore` | Watch build + WebSocket reload/CSS hot-swap server, optional browser launch |
| `extkit build [dir]` | `--browser`, `--mv`, `--all`, `--matrix`, `--analyze`, `--targets <chrome-mv3,...>`, `--target <plasmo-spec>`, `--filter-entrypoint`, `--affected`, `--changed <files>`, `--drop-console`, `--vendor-version`, `--copy-ignore`, `--compile-ignore`, `--mode`, `--save`, `--debug` | Build production bundle(s) and `manifest.json` |
| `extkit pack [dir]` | `--browser`, `--mv`, `--from-build <dir>`, `--zip <path>`, `--prev <manifest>`, `--filename <tpl>`, `--allow-escalation`, `--vendor-version`, `--copy-ignore`, `--compile-ignore` | Archive a build into `.zip` / `.xpi` after an audit gate |
| `extkit publish` | `--target <chrome\|firefox\|edge>`, `--zip <path>`, `--channel <listed\|unlisted\|beta>`, `--against-store <chrome\|firefox>`, `--prev <manifest>`, `--allow-escalation`, `--poll`, `--dry-run` | Upload to a store using env credentials (builds and packs when `--zip` is omitted) |
| `extkit start [dir]` | `--browser`, `--mv` | Production build, then launch the target browser with the extension loaded |
| `extkit preview [dir]` | `--browser`, `--port`, `--json`, `--fake-api`, `--storage <file>`, `--messages <file>`, `--background`, `--locale <code>` | Build, then serve the output over `http://127.0.0.1:<port>/`. With `--fake-api`, pages get a stand-in `chrome`/`browser` ([details](/guide/essentials/testing#previewing-the-pages-without-an-extension)) |
| `extkit install-browser chrome\|firefox[@version]` | `--force`, `--json` | Download a browser into extkit's cache (Chrome for Testing, or Firefox with its SHA-256 checked); `dev --open`, `start` and `test` use it automatically |
| `extkit install-device [dir]` | `--browser`, `--device <id>`, `--from-build <dir>`, `--dry-run`, `--json` | Install the build on a connected device (Android/iOS/HarmonyOS) |
| `extkit safari [dir]` | `--app-name`, `--bundle-id`, `--team`, `--project-location`, `--run`, `--macos-only`, `--force`, `--dry-run`, `--json` | Convert Safari assets into an Xcode project via `xcrun` |

### Test, audit & diagnostics

| Command | Flags | Description |
| :--- | :--- | :--- |
| `extkit test [dir]` | `--browser, -b`, any `bun test` flag | Run `bun test` with `EXTKIT_ROOT_DIR` set; scaffolds a starter E2E test when none exist |
| `extkit audit [dir]` | `--browser`, `--mv`, `--prev <manifest>`, `--strict`, `--baseline <file>`, `--fix`, `--shrink`, `--reviewer-notes`, `--json` | Permission, locale-parity, manifest-schema and CSP checks |
| `extkit doctor [dir]` | `--browser`, `--mv`, `--json` | Environment and generated-artifact health checks |
| `extkit env [dir]` | `--browser`, `--mv` | Print resolved config, output dir and discovered entrypoints as JSON |
| `extkit clean [dir]` | `--profile`, `--all` | Remove `outDir` (and dev browser profiles with `--profile`/`--all`) |
| `extkit prepare [dir]` | `--browser`, `--mv` | Generate `.extkit/types/imports.d.ts`, including `I18nMessageKey` |
| `extkit listing [dir]` | `--browser`, `--mv`, `--write` | Render (or write) localized store listing metadata |
| `extkit mcp [dir]` | `--serve` | Inspect WebMCP tools, or run the MCP stdio server |
| `extkit check-wxt [dir]` | `--json` | Scan a WXT project for migration blockers |
| `extkit inspect <entrypoint> [dir]` | `--browser`, `--mv` | Print resolved manifest contribution and metadata for one entrypoint |
| `extkit smoke [dir]` | `--browser`, `--json` | Run the built output through a browser fixture (allowed/excluded URL matching plus a background-reply assertion) |
| `extkit verify-determinism [dir]` | `--browser`, `--mv`, `--json` | Rebuild twice and compare output hashes byte for byte |
| `extkit capabilities [target]` | `--tier <1\|2\|3\|4>`, `--json` | Print CLI/Bun versions, the adapter matrix, control-bridge actions and feature flags |

### Migration, parity & rehearsal

| Command | Flags | Description |
| :--- | :--- | :--- |
| `extkit migrate [dir]` | `--from <wxt\|plasmo\|extension\|crxjs\|vite-web-extension\|bedframe\|webextension-toolbox\|chrome-extension-boilerplate\|parcel\|rollup-chrome-extension>`, `--write`, `--dry-run`, `--verify`, `--mv2-to-mv3`, `--json` | Detect and rewrite a project onto `extkit` (dry-run by default) |
| `extkit parity <expectedOutDir> [actualOutDir]` | `--browser`, `--mv`, `--json` | Compare two build outputs file by file |
| `extkit rehearse <wxtOutDir> <extkitOutDir>` | `--browser` | Full migration rehearsal with pass/fail report |
| `extkit upgrade-rehearse <prevOutDir> <nextOutDir>` | `--browser` | Rehearse an upgrade between two builds |
| `extkit bundle [dir]` | `--browser`, `--zip`, `--prev`, `--vendor-version`, `--copy-ignore`, `--compile-ignore` | Copy the archive into `dist/submission-bundle/` with its SHA-256 and metadata |
| `extkit compat [target]` / `extkit compatibility` | `--tier`, `--check`, `--probe`, `--json` | Capability matrix, adapter compatibility check, or diagnostic probe scaffold |
| `extkit devices` | `--platform <android\|ios\|harmonyos\|all>`, `--json` | Discover connected devices through adb / hdc / simctl |

### Runtime control (control bridge)

These commands talk to a running `extkit dev` session over its control bridge.

| Command | Arguments / flags | Description |
| :--- | :--- | :--- |
| `extkit reload` | `--json` | Reload the extension in the connected browser |
| `extkit navigate <url>` | `--json` | Navigate the active tab |
| `extkit open <url>` | `--json` | Open a URL in a new tab |
| `extkit eval <expression>` | `--json` | Evaluate JavaScript in the runtime |
| `extkit act` | `--json` | Trigger the extension action popup in the connected runtime; takes no arguments |
| `extkit logs` | `--level`, `--limit`, `--format <json\|ndjson>`, `--json` | Read the session log ring buffer |
| `extkit storage <get\|set\|remove> [key] [value]` | `--json` | Read or mutate extension storage |
| `extkit telemetry [status\|enable\|disable\|clear]` | `--json` | Inspect or toggle local telemetry |
| `extkit version` | `--version, -v` | Print the CLI version |
| `extkit help` | `--help, -h` | Print the full usage block |

The bridge also exposes `status`, `ping` and `logs:clear` (listed by `extkit capabilities`); they have no CLI verb. Every control command fails with a clear error when no `extkit dev` session is running.

---

## `extkitjs` (Main Exports)

Imported from `"extkitjs"` ([`src/index.ts`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/src/index.ts)):

### Configuration & build
- `defineConfig(config: ExtkitConfig): ExtkitConfig`
- `defineExtkitModule(mod | factory)`, and the module helpers `mergeManifest`, `addHook`, `emitFile`, `addPlugin`, `addAlias`, `addDefine`, `isDevelopment` (also at `extkitjs/modules`; see [Modules](/guide/essentials/modules))
- First-party modules: `extkitjs/modules/auto-icons`, `extkitjs/modules/analytics`, `extkitjs/modules/i18n`, `extkitjs/modules/welcome`
- `loadConfig(rootDir?, overrides?)`, `saveProjectDefaults(rootDir, defaults)`
- `createExtkitLogger(config)`
- `buildExtension(rootDir?, options?)`, `buildTargets(rootDir?, options?)` (targets via `options.targets`)
- `startDevServer(rootDir?, options?)`, `classifyDevChange(changedFile?)`
- `discoverEntrypoints(entrypointsDir)`, `prepareProject(rootDir?, overrides?)`
- `findAffectedExtensions(rootDir, changedFiles)`, `findCaseMismatchImports(rootDir)`
- `deduplicateSharedCssChunks`, `scopePluginToPasses`

### Manifest, packaging & publishing
- `ContentSecurityPolicy`, `explainManifestPermissions(manifest, ctx)`, `resolveVendorManifestKeys(manifest, browser)`
- `zipDirectory(sourceDir, outPath)`, `readZipEntry(archivePath, entry)`, `getPackFileExtension(browser)`, `formatPackFilename(template, meta)`
- `createSubmissionBundle(options)`, `generateUpdateManifest(options)`
- `publishExtension(options)`
- `generateStoreListing(rootDir?, options?)`
- `convertSafariExtension(options)`

### Auditing, diagnostics & release safety
- `auditExtension(rootDir?, options?)`, `generateReviewerNotes(report)`
- `runDoctor(rootDir?, options?)`
- `compareBuildOutputs(expectedDir, actualDir)`, `inspectEntrypoint(rootDir, query, options?)`
- `verifyDeterministicBuild(rootDir?, options?)`
- `rehearseMigration(expectedDir, actualDir, options?)`, `rehearseUpgrade(prevDir, nextDir, options?)`
- `verifyMigration(rootDir, options?)`, `runSmokeCheck(builtDir, options?)`, `createFailureReport(input)`
- `runBrowserFixture(spec)`, `launchTestExtension(options?)`

### Migration
- `checkWxtProject(rootDir?)`, `migrateWxtProject(rootDir?, options?)`
- `isPlasmoProject`, `discoverPlasmoEntrypoints`, `migratePlasmoProject`, `parsePlasmoTargetSpec`, `readPlasmoTargets`
- `detectPlasmoParcelrcWarning`, `detectPlasmoFeatureWarnings`
- `detectSourceFramework`, `resolveExtensionPackageRoot`
- `isExtensionJsProject`, `migrateExtensionJsProject`, `detectExtensionJsRspackWarning`
- `isCrxjsProject`, `migrateCrxjsProject`, `isViteWebExtProject`, `migrateViteWebExtProject`
- `isBedframeProject`, `migrateBedframeProject`, `upgradeManifestMv2ToMv3`

### Control bridge & telemetry
- `startControlBridge(options)`, `connectControlBridge(options)`, `readControlSession(rootDir)`, `sendControlCommand(rootDir, action, payload)`, `getControlSessionPath(rootDir)`
- `LogRingBuffer`
- `isTelemetryEnabled`, `setTelemetryEnabled(enabled, rootDir?)`, `recordTelemetryEvent(event, data?, rootDir?)`, `getTelemetryStatus(rootDir?)`, `clearTelemetry(rootDir?)`

### Browser, devices & adapters
- `findBrowserExecutable(browser)`, `launchExtensionBrowser(rootDir, outDir, browser?, devReloadPort?, options?)`, `runExtension(rootDir?, options?)`
- `WebDriverBiDiClient`
- `discoverDevices`, `installOnDevice`, `parseAdbDevicesOutput`, `parseHdcTargetsOutput`, `parseSimctlDevicesOutput`, `formatDevicesReport`, `formatDeviceInstallResult`, `scaffoldDiagnosticProbeExtension`
- `defineBrowserAdapter`, `BrowserAdapterRegistry`, `BUILTIN_BROWSER_ADAPTERS`, `defaultAdapterRegistry`, `getCompatibilityMatrix`, `formatCompatMatrix`, `checkAdapterCompatibility`, `formatCompatCheckReport`

### Runtime helpers
All `extkitjs/client` helpers (entrypoint/UI, RPC, storage, i18n, WebMCP) are re-exported from `extkitjs` for convenience; see the `extkitjs/client` section below for the full list.

### Plugins & bundler compatibility
- `createAutoImportsPlugin()`, `createJsoncPlugin()`, `createQueryImportsPlugin(...)`
- `fromVitePlugin`, `fromRollupPlugin`, `fromRolldownPlugin`, `fromEsbuildPlugin`, `fromUnplugin`
- `createRpcPlugin(context)`
- `vuePlugin`, `sveltePlugin`, `tailwindPlugin`, `solidPlugin`, `unocssPlugin`, `packedLocalesPlugin`

### WebMCP, RPC, storage & i18n
- `defineAgentTool`, `getAgentTools`, `executeAgentTool`, `unregisterAgentTool`, `provideAgentContext`, `clearAgentContext`, `inspectAgentTools`
- `registerRpcService`, `createRpcClient`, `registerMainWorldRpcRelay`, `createMainWorldRpcClient`, `registerRpcPort`, `createRpcPortClient`, `registerRelayService`, `createRelayClient`
- `storage`, `i18n`, `browser`
- `collectUsedI18nKeys`, `pruneUnusedLocaleKeys`
- `handleMcpRequest`, `startMcpServer`

### Testing
- `createExtensionTestContext(rootDir?, options?)`
- `createFakeStorage()`, `createFakeBrowserApi(extensionId?)`, `simulateServiceWorkerRestart(fakeBrowser)`
- `splitShadowRootCss(css)`
- `initProject(dir, template, options?)`

---

## `extkitjs/client` Exports

Browser-safe runtime helpers exported from `"extkitjs/client"` and re-exported through `#imports` ([`src/client.ts`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/src/client.ts)):

- **Entrypoints & UI**: `defineBackground`, `defineContentScript`, `defineUnlistedScript`, `injectScript`, `createContentScriptContext`, `createShadowRootUi`, `createIntegratedUi`, `createIframeUi`, `MatchPattern`, `defineWxtPlugin`, `getEntrypoint`, `registerRuntimeContentScript`, `splitShadowRootCss`
- **Net & app config**: `defineNetRules`, `defineAppConfig`, `useAppConfig`
- **Offscreen, user scripts & side panel**: `ensureOffscreenDocument`, `registerUserScript`, `executeUserScript`, `openSidePanel`, `keepAlive`
- **W3C WebMCP**: `defineAgentTool`, `getAgentTools`, `executeAgentTool`, `unregisterAgentTool`, `provideAgentContext`, `clearAgentContext`
- **RPC**: `registerRpcService`, `createRpcClient`, `registerMainWorldRpcRelay`, `createMainWorldRpcClient`, `registerRpcPort`, `createRpcPortClient`, `registerRelayService`, `createRelayClient`
- **Dev control bridge**: `connectControlBridge` - answers `act` and `storage` command frames from a running `extkit dev` session (or your own bridge)
- **Platform APIs**: `storage`, `browser`, `i18n`
- **Plasmo runtime shims**: `Storage`, `SecureStorage`, `PlasmoPersistentStorage` (alias `PersistStorage`), `sendToBackground`, `sendToContentScript`, `sendToActiveContentScript`, `relay`, `relayMessage`, `sendToBackgroundViaRelay`, `sendViaRelay`, `getPort`, `removePort`, `listenPort`, `listenMessage`, `mountPlasmoCsui`, `startElementSelector`, `requestHostPermissions`, `hasHostPermissions`, `cacheBustUrl`

### Types
`BackgroundDefinition`, `ContentScriptContext`, `ContentScriptDefinition`, `UnlistedScriptDefinition`, `ShadowRootUi*` / `IntegratedUi*` / `IframeUi*` options and handles, `RuntimeContentScriptOptions`, `DeclarativeNetRule`, `OffscreenDocumentOptions`, `UserScriptOptions`, `ExecuteUserScriptOptions`, `OpenSidePanelOptions`, `AgentToolAnnotations`, `AgentToolDefinition`, `ModelContextClient`, `WebModelContext`, `RpcPortChannel`, and the `Plasmo*` message/CSUI/anchor types.

---

## `extkitjs/react` Exports

React hooks from `"extkitjs/react"` ([`src/react.ts`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/src/react.ts)):

- `useStorage<T>(itemOrKey, initialValue?): [T | undefined, setValue, removeValue]` - accepts a `StorageItem<T>` or a Plasmo-style key (`"theme"`, `"sync:count"`); returns a tuple, not Plasmo's object
- `useMessage<TReq, TRes>(handler)` - `@plasmohq/messaging/hook` parity, returns `{ data }`
- `usePort<TReq, TRes>(name)` - long-lived background port, returns `{ data, send, listen }`
- `useMessageRelay(req)` / `useRelay(req, onMessage?)` - `relayMessage` and raw `window.postMessage` bridges
- `useHashedState<T>(key, initialValue)` - `window.location.hash`-synced state (also the default export)
- `useSelector()` - interactive DOM element picker, returns `{ element, isSelecting, start, stop }`
- `usePersistent<T>(key, initialValue?)` - alias of `useStorage` for `@plasmohq/persistent`
- `usePermissionRequest(origins)` - returns `{ granted, request }`

---

## `extkitjs/storage` Exports

- `storage` ([`src/storage.ts`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/src/storage.ts)):
  - `defineItem<T>(fullKey, { fallback, version?, migrations?, onMigrationComplete? })` → `{ key, getValue, setValue, removeValue, watch }`
  - `watch(cb)` calls `cb(newValue, oldValue)` whenever the item changes and returns a function that stops watching. It listens to the browser's `storage.onChanged`, so a write from the popup, the background or a content script reaches the watchers in every one of those contexts, and the one that wrote it. When the item is removed or was never set, the value you get is the `fallback`, not `undefined`. A `defineSecureItem` watcher receives the decrypted value.
  - `defineSecureItem<T>(fullKey, { password, salt?, ... })` - AES-GCM via WebCrypto/PBKDF2
  - `subscribe(item, onValue)` - framework-agnostic hydration + change subscription
- **Types**: `StorageAreaName`, `StorageItem<T>`, `StorageItemOptions<T>`, `SecureStorageItemOptions<T>`

Keys use the `area:key` form (`local:`, `sync:`, `session:`, `managed:`); a bare key defaults to `local`.

---

## `extkitjs/testing` Exports

- `createExtensionTestContext(rootDir?, options?)` → `{ build, manifest, storage, readOutput, getPopupHtml }`
- `createFakeBrowserApi(extensionId?)`, `createFakeStorage()`, `simulateServiceWorkerRestart(fakeBrowser)`
- `fakeBrowser` - shared fake API singleton with `.reset()`
- **Types**: `ExtensionTestContext`, `FakeBrowserApi`, `FakeBrowserApiOptions`, `FakeStorageArea`, `InstalledDetails`

`launchTestExtension()` (real browser E2E) is exported from the main `"extkitjs"` entry.

---

## `extkitjs/frameworks` Exports

Framework `BunPlugin` adapters from `"extkitjs/frameworks"` ([`src/frameworks.ts`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/src/frameworks.ts)):

- `vuePlugin(rootDir?)`, `sveltePlugin(rootDir?)`, `tailwindPlugin(rootDir?)`, `solidPlugin(rootDir?)`, `unocssPlugin(rootDir?)`, `packedLocalesPlugin(rootDir?)`

## `extkitjs/svelte-test`

- `registerSvelteTestPlugin(rootDir?)` - registers `sveltePlugin()` with `Bun.plugin()` so `.svelte` files compile client-side in tests:

```bash
bun test --conditions=browser --preload extkitjs/svelte-test
```

---

## Key Types (`extkitjs`)

- `BrowserTarget = "chrome" | "firefox" | "firefox-android" | "safari" | "edge" | "opera"`
- `ManifestVersion = 2 | 3`
- `BundlerBackend = "bun" | "vite"`
- `EntrypointKind = "background" | "content" | "popup" | "options" | "sidepanel" | "newtab" | "devtools" | "sandbox" | "offscreen" | "dnr" | "unlisted" | ...`
- `ExtkitConfig`, `ResolvedExtkitConfig`, `ExtkitHooks`, `ExtkitModule`, `ExtkitPlugin`, `PerformanceBudgetsConfig`, `ManifestEnv`, `WebExtConfig`, `DevServerConfig`, `SafariConfig`, `FoldersConfig`, `LogLevel`, `LogFormat`
- `DiscoveredEntrypoint`, `BuildResult`, `RpcPortChannel`
- `ControlAction`, `ControlBridgeHandle`, `ControlBridgeOptions`, `ControlLogEntry`, `ControlLogQuery`, `ControlSessionInfo`, `ControlBridgeClientHandle`, `ControlBridgeClientOptions`
- `SafariConvertOptions`, `SafariConvertResult`, `SafariConvertStage`
- `DoctorCheck`, `DoctorReport`, `BuildParityReport`, `DeterministicBuildReport`, `EntrypointInspectResult`
- `ConnectedDevice`, `DeviceDiscoveryReport`, `DeviceInstallResult`, `DevicePlatform`, `DiagnosticProbeResult`
- `BrowserAdapter`, `AdapterCapabilities`, `AdapterCompatFinding`, `CompatibilityMatrixReport`, `SupportTier`

> `extkit.config.ts` / `.extkitrc.json` and the generated `.extkit/` directory keep their historical names; the CLI accepts `extkit`, `extkitjs` and `extkit` as binary names.
