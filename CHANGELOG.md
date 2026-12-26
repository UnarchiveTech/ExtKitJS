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
- `extkit dev` with Tailwind v4: every save scanned the whole project for classes again (55 to 110 ms on a project of 600 to 1,500 files). A save now reads only the files that changed and adds their classes, as Tailwind's own dev servers do. A change to a stylesheet or a Tailwind, extkit or package config starts the scan over, and a class you remove stays in the dev build's CSS until the dev server restarts (production builds are not affected).
- The build checks spent most of their time blanking comments and strings before the pattern scans: 500 ms for 1,500 files, now 14 ms with the same result, and a dev session keeps the result per file content, so a save only reads the file it changed. It was about a quarter of the CPU time of each `extkit dev` save (the checks run after the reload is sent, so the update itself was not delayed).
- `extkit dev` (Chrome, Edge, Opera): saving a content script no longer reloads the extension, so open options pages, side panels and other extension pages keep their state. The dev build registers its content scripts when the worker starts and updates them on each save (`extkit-content-scripts.json`); builds that use `include_globs` or `match_about_blank`, Firefox and production builds keep them in the manifest. Open web pages still run the new code about 40 ms after the save.
- `extkit navigate <url>`, `eval <expression>`, `storage <op> <key>` and `telemetry <subcommand>` took their argument for the project folder and reported "No active control session". An argument is now only a folder when it comes after the command's own arguments.
- `extkit smoke` failed every project: it counted the excluded page as a content script run, and it did not wait for the service worker to start. It now skips the content script checks when the manifest has none that apply.
- `extkit dev` could not be loaded by Chrome, and a saved content script did nothing in projects without host permissions.
- `extkit dev`: one save started 10 to 20 more rebuilds on macOS, each reloading the extension, because a build touched `public/` and the config's temporary file and the watcher took that for edits. A rebuild also listed content scripts in a different order from the first build, so dev reloaded the whole extension instead of the content script. Chunk and asset names carry a hash in dev as well (two modules with the same file name used to fail with "Multiple files share the same output path"), and a failed first build says there is nothing to serve yet. The save line names the saved file and the rebuilt passes.
- `extkit parity --why`: the rows add up to the difference in script size (the packages beyond the first twelve are one row) and sizes are bytes, not characters.
- `extkit dev`: a save took 1.3 to 2 seconds to show up because the extension reload always waited 1.5 seconds first. It now waits only until the page reports that the content script was injected (a background save reloads at once). On a real Chrome run a content script save went from about 2.0 s to 0.5 s and a background save from about 1.95 s to 0.4 s.
- `extkit audit` and the build check no longer stop a build for a permission the code does not need: test, mock, story and `.d.ts` files are skipped, `typeof chrome.x`, `if (chrome.x)` and `chrome.x?.y` count as a feature check (a warning), a `.js` file with JSX is read, a file that cannot be parsed gives a warning instead of an error, a local `chrome` or `browser` variable is not the extension API, `tabs.executeScript`, `insertCSS`, `group` and similar members and `management.getSelf` need no permission, and `contextMenus` and `menus`, and the three `declarativeNetRequest` permissions, stand for each other.
- `extkit doctor --fix` no longer breaks `extkit.config.ts` when the permission list ends in a comment or another object has a `permissions` key, no longer puts `src` in `.gitignore` when the build output is inside `src`, keeps CRLF line endings, does not create `.extkit/` in a folder that is not an extension project, and reads a `tsconfig.json` with comments.
- `extkit check-wxt` no longer crashes on a `package.json` that is not valid JSON, follows `srcDir` and `entrypointsDir`, reports an entrypoint error as a blocker, warns about `runner`, `zip`, `analysis`, `hooks`, `webExt` and `modules`, reads `.mts`, `.cts` and `.cjs` configs, ignores hooks named only in comments or strings, and warns when the folder does not look like a WXT project.
- `extkit audit` reads the `<script>` blocks of `.vue`, `.svelte` and `.astro` files (and `.cjs`, `.mts`, `.cts`), `extkit check-wxt` checks every extension folder of a monorepo and finds `?url` and `?raw` import queries (only inside import paths, never in `node_modules`).
- A build with a custom `outDir` inside the source folder (for example `dist-extkit/chrome-mv3`) read its own bundles as source in the permission audit. That could report a permission the code does not need, and it made the checks take about 190 ms instead of about 35 ms on the heavy benchmark project (a cold build went from about 255 ms to about 125 ms). The audit now skips the output folder.
- `extkit dev`: every save waited 60 ms before the rebuild started; it now waits 20 ms. A popup edit in a Svelte 5 project is in the built output about 65 ms after the save (it was about 95 ms), and an open popup page reloads itself in about 115–160 ms in Chrome.
- Builds read the git commit for the build record from `.git` instead of starting `git` (10 ms to 0.2 ms per build). A linked worktree, a packed ref and a detached HEAD are handled; anything else still asks `git`.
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
