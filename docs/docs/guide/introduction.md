---
description: "ExtKitJS is a Bun-native toolkit for building, testing, auditing and publishing Chrome, Firefox, Edge and Safari extensions."
---

# Introduction

Welcome to **ExtKitJS** - a fast, all-in-one toolkit for building Chrome, Firefox, Safari, Android, and HarmonyOS browser extensions using **Bun**.

Created at **UnarchiveTech** for our own extensions (**Temp Mail & Form Autofill**, **HideIt**, and **WebMCP**), which we had built on Node, Vite and Rollup, ExtKitJS is one Bun-native workflow with 3 installed packages. Whether you are building your **very first browser extension** or **migrating an existing project** from WXT, Plasmo, Extension.js, or CRXJS, ExtKitJS handles manifest generation and bundling automatically.

## How a Browser Extension Works (in 60 Seconds)

Every browser extension is made of a few small pieces that ExtKitJS wires up automatically from your `entrypoints/` folder:

| File in `entrypoints/` | What it does | Example use case |
| :--- | :--- | :--- |
| **`popup.html`** (or `popup/index.html`) | The small window that opens when a user clicks your extension icon in the toolbar | Quick settings, status toggle, login button |
| **`background.ts`** | Runs quietly in the background to handle events, alarms, or API requests | Syncing data, listening for tab changes |
| **`content.ts`** (or `*.content.tsx`) | Runs inside normal web pages (like `https://example.com/*`) | Highlighting text, adding a button onto a webpage |
| **`options.html`** / **`sidepanel.html`** | Full-page settings screen or browser side panel | Preferences page or AI assistant sidebar |

You don't have to hand-write `manifest.json` paths or configure Webpack/Vite - drop files into `entrypoints/`, and ExtKitJS builds the manifest and bundles everything for you.

## Choose Your Path

- **New to ExtKitJS?** Start with the **[2-Minute Quickstart](/guide/installation)** to create and run your first extension.
- **Already have an extension?** Jump to the **[3-Step Migration Guide](/guide/migration-from-wxt)** to move from WXT, Plasmo, Extension.js, or CRXJS without rewriting your app.

## Why Developers Switch to ExtKitJS

| What you get | Why it matters |
| :--- | :--- |
| **Cold build: `101 ms`** (`48 ms` inside the process) | Uses `Bun.build()`, `oxc-parser` and `Bun.Image`. WXT `0.21.5` (Vite) took `2,258 ms` on the same `bench/fixture`: Windows x64, Bun 1.4.6, 3 runs, 2026-11-30. A larger project shows a smaller gap; see [Benchmarks](/guide/benchmarks) |
| **3 installed packages** | WXT `0.21.5` installs 127. There is no Babel, Rollup, `sharp` or `archiver` in the tree |
| **One codebase, every browser** | Build Chrome MV3/MV2, Firefox (`.xpi`), Safari, Firefox Android, and HarmonyOS with `--targets` |
| **Built-in testing & store audit** | `extkit test`, `extkit audit` (catches store rejections early), and `extkit pack` come out of the box |

## Next Steps

- [Quickstart: Create Your First Extension](/guide/installation)
- [Migrate an Existing Extension in 3 Steps](/guide/migration-from-wxt)
- [Entrypoints Explained](/guide/essentials/entrypoints)

## See also

- [Quickstart: Your First Extension in 2 Minutes](/guide/installation)
- [How It Works](/guide/how-it-works)
- [Project Structure](/guide/essentials/project-structure)
- [Command Line](/cli/)
