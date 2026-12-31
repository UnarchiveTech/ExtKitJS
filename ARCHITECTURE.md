# Architecture

**ExtKitJS** (`extkitjs`) is structured as a single-package Bun-native toolchain under `src/` with standalone sites in `website/` (`extkitjs.dev`) and `docs/` (`docs.extkitjs.dev`).

## Layout of `src/`

Files at the top are the package entry points (`cli.ts`, `index.ts`, `client.ts`, `react.ts`, `storage.ts`, `analytics.ts`, `frameworks.ts`, `modules.ts`, `testing.ts`, `svelte-test.ts`, `playwright.ts`) plus `types.ts` and `config.ts`, which every area uses. The rest is grouped by area. A file named like its folder is `index.ts`.

| Folder | What is in it |
| --- | --- |
| `build/` | The build pipeline: passes, manifest, assets, icons, entrypoint discovery, bundler plugins, output folder handling |
| `dev/` | Dev server, dev plan and snippets, the control bridge |
| `browsers/` | Finding, installing and driving browsers and devices |
| `compat/` | Support for other tools' project layouts (Plasmo, Vite). Not optional: config, entrypoints and the build import `plasmo` |
| `quality/` | `audit` (`index.ts`), `doctor`, parity, rehearsal, release diff, `check-wxt` |
| `testing/` | The fake browser and the real-browser test runner |
| `migrate/` | Every `migrate --from` source and its helpers |
| `publish/` | `publish` (`index.ts`), `pack`, Safari, store listing |
| `mcp/` | The MCP server and the agent loop |
| `runtime/` | Code that runs inside the built extension |
| `cli/` | Flags, help, progress, output formatting, and `commands/` (one file per command) |
| `project/` | `init` and `prepare` |
| `util/` | Small helpers shared by several areas, `telemetry` |

The folders import each other in both directions in places (for example `build` and `quality`); they group files, they are not layers.

## Core Pipeline

1. **CLI Dispatch (`src/cli.ts`, `src/cli/help.ts`, `src/cli/ui.ts`):** Parses flags and dispatches commands (`init`, `dev`, `build`, `pack`, `publish`, `test`, `audit`, `doctor`, `migrate`, `prepare`, `safari`, `compat`, `devices`, and live-control verbs).
2. **Configuration (`src/config.ts`, `src/types.ts`):** Loads `extkit.config.{ts,js,mjs,jsonc,json,toml}` (plus WXT/Plasmo fallbacks), resolves aliases/`tsconfig.json` paths, sets up `createExtkitLogger`, and invokes `ExtkitModule` setups and `config:resolved` hooks.
3. **Entrypoint Discovery (`src/build/entrypoints.ts`, `src/compat/plasmo.ts`):** Scans `entrypoints/` (or Plasmo `contents/`, `background/messages/`, `background/ports/`) and extracts static metadata (`matches`, `runAt`, `allFrames`, `world`, `format`) using `oxc-parser` without executing browser code.
4. **Parallel Build Passes (`src/build/index.ts`, `src/frameworks.ts`, `src/compat/vite-compat.ts`):** Runs independent `Bun.build()` passes (background, HTML pages, content scripts, unlisted scripts, workers) in parallel, writes into a staged directory, and swaps atomically into `dist/<browser>-mv<mv>` (`dist/<app>/...` with `apps`).
5. **Manifest, Assets & Icons (`src/build/manifest.ts`, `src/build/assets.ts`, `src/build/icons.ts`):** Generates MV2/MV3 manifests, compiles `locales/*.json` into `_locales/*/messages.json`, and resizes icons with `Bun.Image`.
6. **Live Dev & Control Bridge (`src/dev/index.ts`, `src/dev/control-bridge.ts`, `src/runtime/control-client.ts`, `src/browsers/browser.ts`):** Serves HMR WebSocket updates, binds a token-authenticated loopback control bridge (`.extkit/control-session.json`), and launches browsers with optional `companionExtensions`.
7. **Verification & Release (`src/testing.ts`, `src/testing/fake-browser.ts`, `src/browsers/bidi.ts`, `src/quality/index.ts`, `src/publish/pack.ts`, `src/publish/index.ts`):** Runs unit/BiDi extension tests, audits MV3 CSP and permission escalations, builds deterministic `.zip`/`.xpi` archives, and handles store dry-runs/uploads.
