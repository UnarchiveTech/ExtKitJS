# Changelog

All notable changes to **ExtKitJS** (`extkitjs`) are documented in this file.

## [1.0.0-canary.1] - 2026-12-07

### Added
- **Bun-native build pipeline:** Zero-boilerplate `entrypoints/` discovery with `oxc-parser` static metadata extraction, parallel `Bun.build()` passes, `Bun.Image` icon generation, and `Bun.JSONC`/`Bun.TOML` config loading.
- **Framework adapters:** React 19 (with `reactCompiler`), Svelte 5, Vue 3, SolidJS, Tailwind CSS v4, and UnoCSS, plus universal `fromVitePlugin`, `fromRollupPlugin`, `fromRolldownPlugin`, `fromEsbuildPlugin`, and `fromUnplugin` adapters.
- **Cross-browser & mobile targets:** Chrome (MV3/MV2), Firefox (MV3/MV2, `.xpi`), Safari (`extkit safari` / `convertSafariExtension`), Edge, Opera, Firefox Android (`adb`), and HarmonyOS (`hdc` / `WebNativeMessagingExtensionAbility`).
- **Migration & compatibility:** Automated `extkit migrate` for WXT, Plasmo (including CSUI lifecycle, `@plasmohq/storage`, `@plasmohq/messaging` relay/ports, `@plasmohq/persistent`, `@plasmohq/use-hashed-state`, `@plasmohq/selector`, `@plasmohq/permission-ui`, `PLASMO_PUBLIC_*` types, and `targets` matrix), Extension.js (`define`, `polyfill`, `folders`, `hashContentScripts`, Rspack diagnostics), CRXJS, and Vite Web Extension.
- **Live-session control bridge:** Token-authenticated loopback HTTP/WS broker (`extkit dev`) with ring-buffer logs and `reload`, `navigate`, `eval`, `open`, `act`, `logs`, and `storage` CLI commands.
- **Modern WebExtension APIs:** `storage.defineItem` / `defineSecureItem`, `i18n.t`, typed RPC (`*.rpc.ts`), compile-time DNR (`*.dnr.ts`), W3C WebMCP (`defineAgentTool`, `extkit mcp`), and `.wasm` bundling.
- **Testing, audit & store shipping:** `extkit test` (`fakeBrowser`, `createExtensionTestContext`, WebDriver BiDi), `extkit audit`, `extkit doctor`, `extkit compat`, `extkit devices`, `extkit pack`, and `extkit publish`.
- **Website & docs:** Standalone landing site (`website/` for `extkitjs.dev`) and Bunpress documentation (`docs/` for `docs.extkitjs.dev`).
