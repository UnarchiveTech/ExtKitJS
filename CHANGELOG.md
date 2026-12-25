# Changelog

All notable changes to **ExtKitJS** (`extkitjs`) are documented in this file.

## [Unreleased]

### Breaking
- **`MISSING_PERMISSION` now stops the build.** The audit reads extension API calls from the syntax tree and runs on every build. A call whose permission is not in the manifest is an error with its file, line and fix. Set `checks: { failOn: [] }` to build anyway. `extkit dev` prints the finding and keeps running.
- The dev reload client is emitted as `extkit-reload.js` (it was `__extkit_reload.js`): Chrome refuses to load an extension that has a file whose name starts with an underscore.
- `exactOptionalPropertyTypes` is on, so optional properties in the public types now say `| undefined` where they accept it.

### Added
- **Build checks on every build:** cross-browser problems, store rejection rules with a fix for each finding, and size advice for content scripts, the background script and extension pages (`checks.contentScriptKb`, `backgroundKb`, `pageKb`).
- **Release diff:** what an update changes for users, against the last published manifest, with `NEW_INSTALL_WARNING` and `VERSION_NOT_INCREASED`.
- **`extkit doctor --fix`:** repairs missing types, `.gitignore` entries and permissions.
- **`extkit publish --target safari`** and a generated GitHub Actions workflow for Safari.
- **Smarter dev reload:** the dev server picks the reload from what the build rebuilt, and runs the build checks after the reload is sent.
- Docs: FAQ, content scripts, publishing, testing, environment variables, command line, how it works and upgrading.

### Fixed
- `extkit navigate <url>`, `eval <expression>`, `storage <op> <key>` and `telemetry <subcommand>` took their argument for the project folder and reported "No active control session". An argument is now only a folder when it comes after the command's own arguments.
- `extkit smoke` failed every project: it counted the excluded page as a content script run, and it did not wait for the service worker to start. It now skips the content script checks when the manifest has none that apply.
- `extkit dev` could not be loaded by Chrome, and a saved content script did nothing in projects without host permissions.
- `extkit dev`: one save started 10 to 20 more rebuilds on macOS, each reloading the extension, because a build touched `public/` and the config's temporary file and the watcher took that for edits. A rebuild also listed content scripts in a different order from the first build, so dev reloaded the whole extension instead of the content script. Chunk and asset names carry a hash in dev as well (two modules with the same file name used to fail with "Multiple files share the same output path"), and a failed first build says there is nothing to serve yet. The save line names the saved file and the rebuilt passes.
- `extkit parity --why`: the rows add up to the difference in script size (the packages beyond the first twelve are one row) and sizes are bytes, not characters.
- The docs site shows the newest published version in its header when it is built outside the release workflows (it read the committed `1.0.0-canary.1`).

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
