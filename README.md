# `ExtKitJS` (`extkitjs`)

[![GitHub](https://img.shields.io/badge/GitHub-UnarchiveTech%2FExtKitJS-181717?logo=github)](https://github.com/UnarchiveTech/ExtKitJS)
[![GitLab](https://img.shields.io/badge/GitLab-UnarchiveTech%2FExtKitJS-FC6D26?logo=gitlab)](https://gitlab.com/UnarchiveTech/ExtKitJS)
[![Codeberg](https://img.shields.io/badge/Codeberg-UnarchiveTech%2FExtKitJS-2185D0?logo=codeberg)](https://codeberg.org/UnarchiveTech/ExtKitJS)

**Bun-native cross-browser extension development framework** - fast, batteries-included, and WXT-compatible (`entrypoints/`), powered by Bun 1.4+ and `oxc-parser`.

## Why `ExtKit`?

`ExtKitJS` (`extkitjs`, CLI `extkit`) was created at **UnarchiveTech** because building our own extensions (**Temp Mail & Form Autofill**, **HideIt**, and **WebMCP**) was too slow. Every small change meant waiting on heavy Node/Vite/Rollup build chains and large dependency trees across local dev and CI runs, so we built a Bun-native cross-browser extension development framework instead.

Instead of wrapping external bundlers and utility packages, `ExtKit` takes a **Bun-first approach**: maximizing Bun's built-in primitives (`Bun.build()`, `Bun.serve()`, `Bun.Image`, `Bun.JSONC`, native compression, and hashing) to keep cold starts, dev rebuilds, and CI packaging fast with minimal external dependencies.

## Quick Start

```bash
bunx extkitjs init my-ext --template vanilla-ts
cd my-ext
bun install
bunx extkitjs dev --open popup
```

Build and package for production:

```bash
bunx extkitjs build --analyze
bunx extkitjs pack --from-build dist/chrome-mv3
```

Switch an existing WXT, Plasmo, Extension.js, or CRXJS project (see [MIGRATION.md](MIGRATION.md)):

```bash
bunx extkitjs migrate . --write --verify
bunx extkitjs parity .output/chrome-mv3 dist/chrome-mv3
```

## Key Features

* **Fast incremental & batched builds:** Per-pass dependency tracking skips unchanged passes in dev mode, and compatible classic content scripts batch into a single `Bun.build()` pass.
* **Zero-config or multi-format config:** `extkit.config.ts`/`.js`/`.mjs`, `.jsonc` (`Bun.JSONC.parse`), `.toml` (`Bun.TOML.parse`), dynamic `manifest(env)`, and lifecycle `hooks`.
* **Cross-browser:** Chrome MV3/MV2, Firefox MV3/MV2 (`background.scripts`, `gecko`, `sidebar_action`, `.xpi`), Firefox Android, and Safari WebExtensions (`xcrun` wrapper on macOS).
* **Built-in DX:** `#imports` + `.extkit/types/`, Zero-HTML UI entrypoints (`popup.tsx`, `options.ts`, `sidepanel.vue`), `extkitjs/react` (`useStorage`), typed `i18n` (`locales/*.json`), `storage.defineItem()`, `createShadowRootUi()` + `splitShadowRootCss()`, `Bun.Image` auto-icons, `*.dnr.ts`, `*.rpc.ts`, and W3C WebMCP (`defineAgentTool`).
* **Diagnostics & release safety:** `extkit inspect <entrypoint>`, `extkit parity`, `extkit audit`, `extkit doctor`, `extkit pack --from-build <dir>`, and `extkit publish`.
* **Universal Plugin & Bundler Freedom:** Run `Bun.build()` by default for CI speed, drop in ecosystem plugins via `fromVitePlugin()`, `fromRollupPlugin()`, `fromRolldownPlugin()`, `fromEsbuildPlugin()`, and `fromUnplugin()`, or switch to `bundler: "vite"` whenever you need full Vite parity.

## Common Commands

```bash
extkit init [dir] [--template vanilla-ts|react-ts|vue-ts|svelte-ts|solid-ts|webmcp|workflow] [--native-host]
extkit dev [dir] [--browser chrome|firefox|safari] [--open [popup|options|sidepanel]]
extkit build [dir] [--browser chrome|firefox|safari] [--mv 2|3] [--analyze] [--drop-console]
extkit pack [dir] [--browser chrome|firefox|safari] [--from-build <dir>] [--prev old-manifest.json]
extkit inspect <entrypoint> [dir]
extkit parity <expectedOutDir> [actualOutDir]
extkit audit [dir] [--fix]
extkit doctor [dir]
```

## License

MIT - see [LICENSE](LICENSE).
