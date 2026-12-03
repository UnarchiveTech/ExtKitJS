# Introduction

`bunext` is a **Bun-native Web Extension framework** built from the ground up on **Bun 1.4+** and **`oxc-parser`**. It brings WXT's developer ergonomics—file-based entrypoints, automatic manifest generation, cross-browser MV2/MV3 builds, typed storage, i18n, and Shadow DOM UI—without Vite's dependency tree.

## Prerequisites

These docs assume you have a basic understanding of how browser extensions are structured and how the extension APIs (`chrome.*` / `browser.*`) work. `bunext` does not change how you use those APIs.

:::warning New to extension development?
If you have never written an extension before, follow Chrome's [Hello World tutorial](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world) to create an extension without any framework first, then come back here.
:::

You should also keep Chrome's [Extension docs](https://developer.chrome.com/docs/extensions) and MDN's [WebExtensions docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions) handy — you will refer to them often.

## Why `bunext`?

Traditional extension frameworks layer Vite, Rollup/Rolldown, `esbuild`, `sharp`, `jsonc-parser`, and `archiver` on top of Node.js. On Bun 1.4+, those primitives are already built into the runtime:

| Concern | Traditional (WXT / Vite) | `bunext` (Bun 1.4+) |
| :--- | :--- | :--- |
| **Bundling & HMR** | Vite + Rolldown + esbuild | Native `Bun.build()` + WebSocket reload |
| **AST Metadata Extraction** | Babel / Rollup AST | `oxc-parser` (Rust-native) |
| **Icon Resizing** | `sharp` / native addons | Built-in `Bun.Image` |
| **JSONC / TOML Configs** | `jsonc-parser` / `@iarna/toml` | Built-in `Bun.JSONC` & `Bun.TOML` |
| **Zipping / `.xpi` Packing** | `archiver` / `jszip` | Native Bun zipping (`zipDirectory`) |
| **Installed Packages** | 127 packages | **3 packages** (42x fewer) |

## Architecture Highlights

1. **Zero-Config Entrypoint Discovery**: Drop files into `entrypoints/` and `bunext` infers `manifest.json` entries, permissions, and `web_accessible_resources`.
2. **Statically Analyzed Content Scripts**: `oxc-parser` extracts `matches`, `runAt`, `allFrames`, `world`, `registration`, `cssInjectionMode`, and `format` without executing browser code in Node/Bun.
3. **First-Class Modern Web Standards**: Built-in support for **W3C WebMCP** (`navigator.modelContext`), compile-time **Declarative Net Request** (`*.dnr.ts`), typed **Cross-Context RPC** (`*.rpc.ts`), and **WebAssembly** (`.wasm`).
4. **Smooth WXT Migration**: Includes `bunext check` to scan WXT repos for blockers, `fromVitePlugin()` for Vite plugin reuse, and `bundler: "vite"` as an opt-in escape hatch.

## Next Steps

- [Install & scaffold your first extension](/guide/installation)
- [Learn about file-based entrypoints](/guide/essentials/entrypoints)
- [Check WXT vs `bunext` benchmarks](/guide/benchmarks)
