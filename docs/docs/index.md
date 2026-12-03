---
layout: home
title: Bun-Native Web Extension Framework
hero:
  name: bunext
  text: Bun-Native Web Extension Framework
  tagline: Build, test, audit, and ship Chrome, Firefox, and Safari extensions 24.8x faster with Bun 1.4+ and oxc-parser.
  image:
    src: /hero-logo.svg
    alt: bunext logo
  actions:
    - theme: brand
      text: Get Started
      link: /guide/installation
    - theme: alt
      text: Introduction
      link: /guide/introduction
    - theme: alt
      text: Migrate from WXT
      link: /guide/migration-from-wxt
features:
  - icon: ⚡
    title: 24.8x Faster Builds
    details: Powered by Bun.build(), Bun.Image, Bun.JSONC, and oxc-parser with 42x fewer dependencies than Vite/WXT.
    link: /guide/benchmarks
    linkText: View benchmarks
  - icon: 🌐
    title: Cross-Browser MV2 & MV3
    details: Build Chrome MV3/MV2, Firefox (background.scripts, sidebar_action, .xpi), and Safari WebExtensions from one codebase.
    link: /guide/essentials/target-browsers
    linkText: Target browsers
  - icon: 📂
    title: File-Based Entrypoints
    details: Zero-boilerplate manifest generation from entrypoints/ with static oxc-parser metadata extraction.
    link: /guide/essentials/entrypoints
    linkText: Entrypoints guide
  - icon: 🎨
    title: Framework Agnostic
    details: First-class React 19 Compiler support plus built-in BunPlugins for Vue, Svelte 5, Solid, Tailwind v4, and UnoCSS.
    link: /guide/essentials/frontend-frameworks
    linkText: Add a framework
  - icon: 🤖
    title: W3C WebMCP Ready
    details: Expose typed AI-agent tools on navigator.modelContext with defineAgentTool() and inspect them via bunext mcp.
    link: /webmcp
    linkText: WebMCP docs
  - icon: 🛡️
    title: Store Audit & Typed DNR
    details: Catch permission escalation and eval() CSP blockers with bunext audit, and compile *.dnr.ts rulesets at build time.
    link: /rpc-and-dnr
    linkText: RPC & DNR
  - icon: 💾
    title: Storage & Type-Safe i18n
    details: Unified storage.defineItem() across local/sync/session/managed and typed I18nMessageKey via bunext prepare.
    link: /storage
    linkText: Storage & i18n
  - icon: 🦀
    title: First-Class WebAssembly
    details: Bundle Rust/C++ .wasm modules with automatic wasm-unsafe-eval CSP and web_accessible_resources wiring.
    link: /wasm
    linkText: WebAssembly guide
  - icon: 🧪
    title: Built-in Test, Dev & Pack
    details: Instant WebSocket HMR dev server, createExtensionTestContext() for bun test, and automated store packaging.
    link: /guide/essentials/dev-and-testing
    linkText: Dev & testing
---
