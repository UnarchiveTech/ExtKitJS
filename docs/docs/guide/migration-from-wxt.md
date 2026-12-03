# Migrating from WXT, Plasmo & Extension.js

## 1. Run `bunext check` or `bunext migrate`

Inspect any existing WXT project (including monorepos with `apps/*/entrypoints` or `packages/*/entrypoints`):

```bash
bunx bunext check ./my-wxt-extension
```

`bunext check` reports concrete blockers (such as `configureServer`, `generateBundle`, or `transformIndexHtml`) and 1-to-1 Bun plugin replacements (`@tailwindcss/vite` → `bun-plugin-tailwind` or auto-detected `@tailwindcss/node`, `@wxt-dev/module-svelte` → `bunext/frameworks#sveltePlugin` (auto-detected when `svelte` is installed), `@wxt-dev/module-vue` → `bunext/frameworks#vuePlugin` (auto-detected), `jsonc-parser` → built-in `Bun.JSONC.parse()`).

To migrate automatically:

```bash
bunx bunext migrate ./my-extension --dry-run
bunx bunext migrate ./my-extension --from wxt
```

## 2. Config Compatibility (`bunext.config.ts`)

* Supports `.ts`, `.js`, `.jsonc` (`Bun.JSONC.parse`), `.toml` (`Bun.TOML.parse`), and zero-config.
* Supports `manifest: ({ browser, manifestVersion, mode }) => ({ ... })`, `modules` (`defineBunextModule`), and lifecycle `hooks` (`build:before`, `build:manifestGenerated`, `build:done`).
* Supports `defineAppConfig()` / `useAppConfig()`.
* Built-in `?inline`, `?raw`, `?url`, `?worker`, and `.jsonc` import loaders.

## 3. Known Differences from WXT

### `createShadowRootUi` Signature
WXT passes `(ctx, options)` asynchronously and exposes `ui.mounted`; `bunext` takes `(options)` synchronously:

```ts
// Before (WXT)
const ui = await createShadowRootUi(ctx, {
  name: "my-widget",
  position: "inline",
  anchor: "#root",
  onMount(container) { /* mount */ },
});
ui.mount();

// After (bunext)
const ui = createShadowRootUi({
  name: "my-widget",
  position: "inline",
  anchor: "#root",
  watch: true,
  onMount(container) { /* mount */ },
});
ui.mount();
```

### `cssInjectionMode: "ui"`
In `"ui"` mode, `bunext` emits `content-scripts/<name>.css` and omits it from `manifest.json` `content_scripts[].css`, so your script can pass CSS into `createShadowRootUi`:

```ts
// Before (WXT) — auto-imported entrypoint CSS is injected via `css` in `defineContentScript`
// After (bunext) — import CSS with `?inline` and pass it to `createShadowRootUi`
import uiCss from "./style.css?inline";
createShadowRootUi({ name: "my-ui", css: uiCss, onMount(el) { ... } });
```

### Chrome MV2 `browser.*` Promises
`bunext`'s `browser` wrapper delegates to `globalThis.browser ?? globalThis.chrome` without bundling `webextension-polyfill`. Unlike WXT, Chrome MV2 callback-only `chrome.*` APIs are not auto-wrapped in Promises.

## 4. Migrating from Extension.js (Migrate, Then Build)

Unlike WXT and Plasmo, **`bunext build` is NOT zero-config for Extension.js projects**: `loadConfig()` only reads `bunext.config.*`, `wxt.config.*`, and Plasmo's `package.json#manifest` (it never reads a root `manifest.json`), and Extension.js's `pages/` / `scripts/` conventions are not auto-discovered.

**Always run `bunext migrate --from extension` first, then `bunext build`:**

```bash
bunx bunext migrate ./my-extjs-project --from extension --dry-run
bunx bunext migrate ./my-extjs-project --from extension
bunx bunext build ./my-extjs-project
```

How Extension.js files map into `bunext`:
- `manifest.json` → `bunext.config.ts` (`chromium:`/`chrome:` prefixed keys unwrapped; entrypoint fields stripped)
- `background` / `action.default_popup` / `options_ui` / `side_panel` / `content_scripts` → `entrypoints/`
- `pages/*.html` / `scripts/*.ts` → move manually into `entrypoints/*.html` / `entrypoints/*.unlisted.ts` if not referenced in `manifest.json`
- `public/` → stays `public/`

## 5. Custom Vite Plugins & Escape Hatch

* Use `fromVitePlugin()` or `fromUnplugin()` from `"bunext"` inside `Bun.build()`.
* If a project requires Vite-only hooks (`configureServer`, `generateBundle`, `transformIndexHtml`), set `bundler: "vite"` in `bunext.config.ts` as an opt-in escape hatch.
