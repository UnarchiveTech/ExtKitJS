# `bunext`

[![GitHub](https://img.shields.io/badge/GitHub-UnarchiveTech%2Fbunext-181717?logo=github)](https://github.com/UnarchiveTech/bunext)
[![GitLab](https://img.shields.io/badge/GitLab-UnarchiveTech%2Fbunext-FC6D26?logo=gitlab)](https://gitlab.com/UnarchiveTech/bunext)
[![Codeberg](https://img.shields.io/badge/Codeberg-UnarchiveTech%2Fbunext-2185D0?logo=codeberg)](https://codeberg.org/UnarchiveTech/bunext)

**Bun-native Web Extension Framework** — fast, batteries-included, and WXT-compatible (`entrypoints/`), powered by Bun 1.4+ and `oxc-parser`.

## Why `bunext`?

`bunext` started out of real-world CI/CD pain while maintaining multiple browser extensions—including **Temp Mail**, **Autofill**, **Hideit**, and **WebMCP**. Every small change meant waiting on heavy Node/Vite/Rollup build chains and large dependency trees across CI runs.

Instead of wrapping external bundlers and utility packages, `bunext` takes a **Bun-first approach**: maximizing Bun's built-in primitives (`Bun.build()`, `Bun.serve()`, `Bun.Image`, `Bun.JSONC`, native compression, and hashing) to keep cold starts, dev rebuilds, and CI packaging fast with minimal external dependencies.

## Quick Start

```bash
bunx bunext init my-ext --template vanilla-ts
cd my-ext
bun install
bunx bunext dev --open popup
```

Build and package for production:

```bash
bunx bunext build --analyze
bunx bunext pack --from-build dist/chrome-mv3
```

Switch an existing WXT, Plasmo, Extension.js, or CRXJS project (see [MIGRATION.md](MIGRATION.md)):

```bash
bunx bunext migrate . --write --verify
bunx bunext parity .output/chrome-mv3 dist/chrome-mv3
```

## Key Features

* **Fast incremental & batched builds:** Per-pass dependency tracking skips unchanged passes in dev mode, and compatible classic content scripts batch into a single `Bun.build()` pass.
* **Zero-config or multi-format config:** `bunext.config.ts`/`.js`/`.mjs`, `.jsonc` (`Bun.JSONC.parse`), `.toml` (`Bun.TOML.parse`), dynamic `manifest(env)`, and lifecycle `hooks`.
* **Cross-browser:** Chrome MV3/MV2, Firefox MV3/MV2 (`background.scripts`, `gecko`, `sidebar_action`, `.xpi`), Firefox Android, and Safari WebExtensions (`xcrun` wrapper on macOS).
* **Built-in DX:** `#imports` + `.bunext/types/`, Zero-HTML UI entrypoints (`popup.tsx`, `options.ts`, `sidepanel.vue`), `bunext/react` (`useStorage`), typed `i18n` (`locales/*.json`), `storage.defineItem()`, `createShadowRootUi()` + `splitShadowRootCss()`, `Bun.Image` auto-icons, `*.dnr.ts`, `*.rpc.ts`, and W3C WebMCP (`defineAgentTool`).
* **Diagnostics & release safety:** `bunext inspect <entrypoint>`, `bunext parity`, `bunext audit`, `bunext doctor`, `bunext pack --from-build <dir>`, and `bunext publish`.
* **Universal Plugin & Bundler Freedom:** Run `Bun.build()` by default for CI speed, drop in ecosystem plugins via `fromVitePlugin()`, `fromRollupPlugin()`, `fromRolldownPlugin()`, `fromEsbuildPlugin()`, and `fromUnplugin()`, or switch to `bundler: "vite"` whenever you need full Vite parity.

## Common Commands

```bash
bunext init [dir] [--template vanilla-ts|react-ts|vue-ts|svelte-ts|solid-ts|webmcp|workflow] [--native-host]
bunext dev [dir] [--browser chrome|firefox|safari] [--open [popup|options|sidepanel]]
bunext build [dir] [--browser chrome|firefox|safari] [--mv 2|3] [--analyze] [--drop-console]
bunext pack [dir] [--browser chrome|firefox|safari] [--from-build <dir>] [--prev old-manifest.json]
bunext inspect <entrypoint> [dir]
bunext parity <expectedOutDir> [actualOutDir]
bunext audit [dir] [--fix]
bunext doctor [dir]
```

## License

MIT — see [LICENSE](LICENSE).
