# `ExtKitJS` (`extkitjs`)

[![GitHub](https://img.shields.io/badge/GitHub-UnarchiveTech%2FExtKitJS-181717?logo=github)](https://github.com/UnarchiveTech/ExtKitJS)
[![GitLab](https://img.shields.io/badge/GitLab-UnarchiveTech%2FExtKitJS-FC6D26?logo=gitlab)](https://gitlab.com/UnarchiveTech/ExtKitJS)
[![Codeberg](https://img.shields.io/badge/Codeberg-UnarchiveTech%2FExtKitJS-2185D0?logo=codeberg)](https://codeberg.org/UnarchiveTech/ExtKitJS)

**Bun-native cross-browser extension development framework** - fast, batteries-included, and WXT-compatible (`entrypoints/`), powered by Bun 1.5+ and `oxc-parser`. Needs Bun installed; `npx extkitjs` works on Node machines that have Bun and explains how to install it otherwise ([details](https://github.com/UnarchiveTech/ExtKitJS/blob/main/docs/NODE_SUPPORT.md)).

## Why `ExtKit`?

`ExtKitJS` (`extkitjs`, CLI `extkit`) was created at **UnarchiveTech** for our own extensions (**Temp Mail & Form Autofill**, **HideIt**, and **WebMCP**), which we had built on Node, Vite and Rollup. It is a Bun-native cross-browser extension toolchain with 3 installed packages (WXT 0.21.5 installs 127), and its own `audit`, `pack` and `migrate` commands. On `bench/fixture` a cold Chrome build takes `101 ms`, against `2,258 ms` for WXT 0.21.5 (Windows x64, Bun 1.4.6, 3 runs, 2026-11-30; see [the benchmark](https://github.com/UnarchiveTech/ExtKitJS/blob/main/bench/BENCHMARK.md)).

Instead of wrapping external bundlers and utility packages, `ExtKit` takes a **Bun-first approach**: maximizing Bun's built-in primitives (`Bun.build()`, `Bun.serve()`, `Bun.Image`, `Bun.JSONC`, native compression, and hashing) to keep cold starts, dev rebuilds, and CI packaging fast with minimal external dependencies.

## Quick Start

```bash
bunx extkitjs@canary init my-ext --template vanilla-ts
cd my-ext
bun install
bunx extkitjs dev --open popup
```

Build and package for production:

```bash
bunx extkitjs build --analyze
bunx extkitjs pack --from-build dist/chrome-mv3
```

Switch an existing WXT, Plasmo, Extension.js, CRXJS or one of six more tools (see the [migration guide](https://docs.extkitjs.dev/guide/migration-overview)):

```bash
bunx extkitjs migrate . --write --verify
bunx extkitjs parity .output/chrome-mv3 dist/chrome-mv3
```

## Key Features

* **Fast cold builds:** a cold build of the same small project takes about 60-80 ms, against about 520 ms for WXT and about 1.6 s for Plasmo (Bun 1.5.1, Apple silicon, every tool on its latest release, 2026-12-22). These are tiny fixtures, so read it as startup cost, not a large-app result; in the browser, a content script costs the same whichever tool built it. Method, all frameworks and how to rerun: [bench/BENCHMARK.md](https://github.com/UnarchiveTech/ExtKitJS/blob/main/bench/BENCHMARK.md).
* **Fast incremental & batched builds:** Per-pass dependency tracking skips unchanged passes in dev mode, and compatible classic content scripts batch into a single `Bun.build()` pass.
* **Zero-config or multi-format config:** `extkit.config.ts`/`.js`/`.mjs`, `.jsonc` (`Bun.JSONC.parse`), `.toml` (`Bun.TOML.parse`), dynamic `manifest(env)`, and lifecycle `hooks`.
* **Cross-browser:** Chrome MV3/MV2, Firefox MV3/MV2 (`background.scripts`, `gecko`, `sidebar_action`, `.xpi`), Firefox Android, and Safari WebExtensions (`xcrun` wrapper on macOS).
* **Built-in DX:** `#imports` + `.extkit/types/`, Zero-HTML UI entrypoints (`popup.tsx`, `options.ts`, `sidepanel.vue`), `extkitjs/react` (`useStorage`), typed `i18n` (`locales/*.json`), `storage.defineItem()`, `createShadowRootUi()` + `splitShadowRootCss()`, `Bun.Image` auto-icons, `*.dnr.ts`, `*.rpc.ts`, and W3C WebMCP (`defineAgentTool`).
* **Diagnostics & release safety:** `extkit inspect <entrypoint>`, `extkit parity`, `extkit audit`, `extkit doctor`, `extkit pack --from-build <dir>`, and `extkit publish`.
* **Universal Plugin & Bundler Freedom:** Run `Bun.build()` by default for CI speed, drop in ecosystem plugins via `fromVitePlugin()`, `fromRollupPlugin()`, `fromRolldownPlugin()`, `fromEsbuildPlugin()`, and `fromUnplugin()`, or switch to `bundler: "vite"` whenever you need full Vite parity.
* **Smaller output when you need it:** Bun's minifier writes a few percent more code than Rolldown-based tools. Set `minifier: "oxc"` (and `bun add -d oxc-minify`) to run Oxc's minifier over the finished JavaScript: on a real Svelte 5 extension the JS was 3.2% smaller (gzipped size equal to WXT's) for about 0.4 s more build time. It is off by default and never makes a file larger; see [Configuration](https://docs.extkitjs.dev/guide/essentials/configuration#smaller-output-with-the-oxc-minifier).

## Common Commands

```bash
extkit init [dir] [--template vanilla-ts|react-ts|vue-ts|svelte-ts|solid-ts|webmcp|workflow] [--native-host]
extkit dev [dir] [--browser chrome|firefox|safari] [--open [popup|options|sidepanel]]
extkit build [dir] [--browser chrome|firefox|safari] [--mv 2|3] [--analyze] [--drop-console]
extkit pack [dir] [--browser chrome|firefox|safari] [--from-build <dir>] [--prev old-manifest.json]
extkit pack --all   # one package per browser in `targets` (Chrome and Firefox if none are set); Firefox gets an .xpi; Safari is skipped, use `extkit safari`
extkit inspect <entrypoint> [dir]
extkit parity <expectedOutDir> [actualOutDir]
extkit audit [dir] [--fix]
extkit doctor [dir]
```

## Community

Questions and ideas: [Discussions](https://github.com/UnarchiveTech/ExtKitJS/discussions). Bugs: [Issues](https://github.com/UnarchiveTech/ExtKitJS/issues/new/choose). New here? See [Your first contribution](https://github.com/UnarchiveTech/ExtKitJS/blob/main/CONTRIBUTING.md#your-first-contribution) and the [Code of Conduct](https://github.com/UnarchiveTech/ExtKitJS/blob/main/CODE_OF_CONDUCT.md). Built something? Add it to the [showcase](https://docs.extkitjs.dev/guide/showcase).

## License

MIT - see [LICENSE](https://github.com/UnarchiveTech/ExtKitJS/blob/main/LICENSE).
