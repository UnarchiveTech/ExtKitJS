# Why not WXT?

WXT is the most complete extension framework today, and it is actively maintained. If it works for you, there is no reason to move. This page is for deciding.

## Stay on WXT if

- **You depend on Vite plugins.** WXT builds with Vite, so any Vite plugin works as written. extkit builds with `Bun.build()`; `fromVitePlugin()` wraps many plugins and `bundler: "vite"` is an escape hatch, but a plugin that uses Vite-only hooks (`configureServer`, `generateBundle`, `transformIndexHtml`) needs the escape hatch.
- **Your team or CI is on Node.** extkit needs Bun 1.5 or newer, on every machine that builds.
- **You want a large community.** WXT's docs, examples, Discord and module list are far bigger than extkit's. extkit is at `1.0.0-canary.1`.
- **You use WXT modules that extkit has no equivalent for.** extkit ships auto-icons, analytics and i18n ([Modules](/guide/essentials/modules)); `@wxt-dev/unocss` and the framework modules are covered by auto-detection; anything else must be ported.

## Move to extkit if

- **Build time matters.** On the WXT starters, cold builds were 4.1× to 9.9× faster ([case studies](/guide/case-studies)); on public WXT repositories 3× to 26× ([benchmarks](/guide/benchmarks)).
- **You want fewer dependencies.** On the benchmark fixture, WXT installed 127 packages and extkit 3.
- **You want the same conventions.** `entrypoints/`, `defineBackground`, `defineContentScript`, `storage`, `i18n` and `#imports` carry over, so the migration changes config and imports, not your code. See [Migrating from WXT](/guide/migration-from-wxt).
- **You target Safari.** extkit converts a Safari build into an Xcode project (`extkit safari`).

## What the migration does and does not do

`extkit migrate --from wxt` writes `extkit.config.ts`, rewrites `wxt/*` imports, maps `@wxt-dev/auto-icons` and `@wxt-dev/i18n`, and warns about the rest (analytics providers, custom Vite hooks, modules it does not know). It does not remove WXT from your `package.json`; do that after the build passes.

You can try it without risk: run `extkit migrate . --dry-run`, or migrate a copy.
