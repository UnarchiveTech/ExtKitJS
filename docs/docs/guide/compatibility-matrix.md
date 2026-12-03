# Compatibility Matrix (WXT / Plasmo / Extension.js)

Legend: ✅ Full / native parity · ⚠️ Partial / different signature · ❌ Not supported zero-config

| Feature | WXT | Plasmo | Extension.js | Exact `bunext` Caveat |
| :--- | :---: | :---: | :---: | :--- |
| **`createShadowRootUi` signature** | ✅ | ⚠️ | — | `bunext` supports both WXT's `await createShadowRootUi(ctx, opts)` (auto-cleaned via `ctx.onInvalidated`) and the synchronous 1-argument `createShadowRootUi(opts)`. In Plasmo CSUI (`contents/*.tsx`), `getInlineAnchor`, `getInlineAnchorList`, `getOverlayAnchor`, `getShadowHostId`, `mountShadowHost`, `getStyle` are auto-adapted. |
| **`useStorage` tuple** | — | ⚠️ | — | `bunext/react` returns `[value, setValue, removeValue]` (3rd element is a function, whereas Plasmo returns `{ setRenderValue, setStoreValue, remove, isLoading }`) and accepts both `StorageItem<T>` and Plasmo string keys (`"theme"`, `"sync:count"`). |
| **`cssInjectionMode`** | ✅ | — | — | Supports `"manifest"`, `"ui"`, and `"manual"`. In `"ui"` / `"manual"` mode, CSS files are emitted as `content-scripts/<name>.css` and stripped from `manifest.json` `content_scripts[].css` (load manually or via `import "./style.css?inline"` into `createShadowRootUi`). |
| **Public-asset imports** | ✅ | ⚠️ | ⚠️ | Root-relative `/icons/32.png` and `./theme.js` in HTML pass through if present in `public/` (or Plasmo `assets/`). JS/TS `/x.png`, `./x.png`, `?url`, `url:`, and `data-url:` imports in ISOLATED content scripts rewrite to `runtime.getURL(...)` + auto-WAR; `world: "MAIN"` inlines assets as `data:` URIs. |
| **Entrypoint discovery** | ✅ | ✅ | ⚠️ | Zero-config discovers WXT `entrypoints/` and Plasmo root/`src/` (`popup.tsx`, `contents/*.tsx`, `background/messages/*.ts`). Extension.js (`manifest.json` root, `pages/`, `scripts/`) requires `bunext migrate --from extension` first. |
| **Config loading** | ⚠️ | ✅ | ❌ | Reads `bunext.config.*`, `wxt.config.*` (with ESM/top-level `await`, falls back to static `srcDir` if Vite-only imports fail), and Plasmo `package.json#manifest`. Root `manifest.json` is not read by `loadConfig()`. |
| **`wxt/utils/*` & `ContentScriptContext`** | ✅ | — | — | `wxt/utils/define-background`, `define-content-script`, `define-unlisted-script`, `inject-script`, and `content-script-context` execute `main(ctx)` at runtime with `isInvalid`, `signal`, `onInvalidated()`, and auto-cleaned timers/listeners. |
| **Chrome MV2 `browser.*` promise API** | ⚠️ | ⚠️ | — | `bunext`'s `browser` wrapper delegates to `globalThis.browser ?? globalThis.chrome` without injecting `webextension-polyfill`, so Chrome MV2 callback-only `chrome.*` APIs are not auto-promisified. |
| **Frameworks (React / Vue / Svelte / Solid / Tailwind)** | ✅ | ✅ | ✅ | React/JSX & Tailwind v3/v4 (`bun-plugin-tailwind` or `@tailwindcss/node`+`@tailwindcss/oxide`) and Vue/Svelte (`@vue/compiler-sfc`, `svelte/compiler`) auto-detect zero-config. Solid/UnoCSS require `bunext.config.ts` plugins. |
