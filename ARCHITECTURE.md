# Architecture

**ExtKitJS** (`extkitjs`) is structured as a single-package Bun-native toolchain under `src/` with standalone sites in `website/` (`extkitjs.dev`) and `docs/` (`docs.extkitjs.dev`).

## Core Pipeline

1. **CLI Dispatch (`src/cli.ts`, `src/cli-help.ts`, `src/cli-ui.ts`):** Parses flags and dispatches commands (`init`, `dev`, `build`, `pack`, `publish`, `test`, `audit`, `doctor`, `migrate`, `prepare`, `safari`, `compat`, `devices`, and live-control verbs).
2. **Configuration (`src/config.ts`, `src/types.ts`):** Loads `bunext.config.{ts,js,mjs,jsonc,json,toml}` (plus WXT/Plasmo fallbacks), resolves aliases/`tsconfig.json` paths, sets up `createExtkitLogger`, and invokes `BunextModule` setups and `config:resolved` hooks.
3. **Entrypoint Discovery (`src/entrypoints.ts`, `src/plasmo.ts`):** Scans `entrypoints/` (or Plasmo `contents/`, `background/messages/`, `background/ports/`) and extracts static metadata (`matches`, `runAt`, `allFrames`, `world`, `format`) using `oxc-parser` without executing browser code.
4. **Parallel Build Passes (`src/build.ts`, `src/frameworks.ts`, `src/vite-compat.ts`):** Runs independent `Bun.build()` passes (background, HTML pages, content scripts, unlisted scripts, workers) in parallel, writes into a staged directory, and swaps atomically into `dist/<browser>-mv<mv>`.
5. **Manifest, Assets & Icons (`src/manifest.ts`, `src/assets.ts`, `src/icons.ts`):** Generates MV2/MV3 manifests, compiles `locales/*.json` into `_locales/*/messages.json`, and resizes icons with `Bun.Image`.
6. **Live Dev & Control Bridge (`src/dev.ts`, `src/control-bridge.ts`, `src/control-client.ts`, `src/browser.ts`):** Serves HMR WebSocket updates, binds a token-authenticated loopback control bridge (`.bunext/control-session.json`), and launches browsers with optional `companionExtensions`.
7. **Verification & Release (`src/testing.ts`, `src/fake-browser.ts`, `src/bidi.ts`, `src/audit.ts`, `src/pack.ts`, `src/publish.ts`):** Runs unit/BiDi extension tests, audits MV3 CSP and permission escalations, builds deterministic `.zip`/`.xpi` archives, and handles store dry-runs/uploads.
