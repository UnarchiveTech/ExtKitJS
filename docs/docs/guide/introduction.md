# Introduction

Welcome to **ExtKitJS** — a fast, all-in-one toolkit for building Chrome, Firefox, Safari, Android, and HarmonyOS browser extensions using **Bun**.

Whether you are building your **very first browser extension** or **migrating an existing project** from WXT, Plasmo, Extension.js, or CRXJS, ExtKitJS gives you one simple workflow with zero bundler headaches.

## How a Browser Extension Works (in 60 Seconds)

Every browser extension is made of a few small pieces that ExtKitJS wires up automatically from your `entrypoints/` folder:

| File in `entrypoints/` | What it does | Example use case |
| :--- | :--- | :--- |
| **`popup.html`** (or `popup/index.html`) | The small window that opens when a user clicks your extension icon in the toolbar | Quick settings, status toggle, login button |
| **`background.ts`** | Runs quietly in the background to handle events, alarms, or API requests | Syncing data, listening for tab changes |
| **`content.ts`** (or `*.content.tsx`) | Runs inside normal web pages (like `https://example.com/*`) | Highlighting text, adding a button onto a webpage |
| **`options.html`** / **`sidepanel.html`** | Full-page settings screen or browser side panel | Preferences page or AI assistant sidebar |

You don't have to hand-write `manifest.json` paths or configure Webpack/Vite — drop files into `entrypoints/`, and ExtKitJS builds the manifest and bundles everything for you.

## Choose Your Path

- **New to ExtKitJS?** Start with the **[2-Minute Quickstart](/guide/installation)** to create and run your first extension.
- **Already have an extension?** Jump to the **[3-Step Migration Guide](/guide/migration-from-wxt)** to move from WXT, Plasmo, Extension.js, or CRXJS without rewriting your app.

## Why Developers Switch to ExtKitJS

| What you get | Why it matters |
| :--- | :--- |
| **Instant builds (`~80ms`)** | Powered by `Bun.build()`, `oxc-parser`, and `Bun.Image` — up to **22.3x faster** than Vite-based tools |
| **42x fewer dependencies** | No sprawling `node_modules` tree of Babel, Rollup, `sharp`, or `archiver` |
| **One codebase, every browser** | Build Chrome MV3/MV2, Firefox (`.xpi`), Safari, Firefox Android, and HarmonyOS with `--targets` |
| **Built-in testing & store audit** | `extkit test`, `extkit audit` (catches store rejections early), and `extkit pack` come out of the box |

## Next Steps

- [Quickstart: Create Your First Extension](/guide/installation)
- [Migrate an Existing Extension in 3 Steps](/guide/migration-from-wxt)
- [Entrypoints Explained](/guide/essentials/entrypoints)
