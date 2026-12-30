# Migrating from WXT

Moving an existing extension from **WXT**, **Plasmo**, **Extension.js**, **CRXJS**, or **Vite Web Extension** takes three commands. ExtKitJS inspects your project, rewrites config and imports safely, and sets up TypeScript types automatically.

## The 3-Step Migration

### Step 1: Preview what will change (`--dry-run`)

Run this inside your project folder (or pass the folder path). Nothing is modified yet:

```bash
bunx extkitjs migrate . --dry-run
```

`extkit` auto-detects your current framework and prints every file it plans to create or update, plus any warnings.

### Step 2: Apply the migration (`--write`)

Once the preview looks good, write the changes:

```bash
bunx extkitjs migrate . --write
bun add -D extkitjs
```

For a WXT project the migration also points `tsconfig.json` at `./.extkit/tsconfig.json` (instead of `./.wxt/tsconfig.json`; `extkit prepare` or a build generates it), adds `extkitjs` to `devDependencies` at the version you are running, and prints the summary of files it changed, copied and removed. `wxt` and any `@wxt-dev/*` modules stay in `devDependencies` on purpose, because other code may still import from them; the migration warns about them, and you remove them once the build passes.

*(If you want to specify the source framework explicitly, pass `--from wxt`, `--from plasmo`, `--from extension`, `--from crxjs`, `--from vite-web-extension`, `--from bedframe`, `--from webextension-toolbox`, `--from chrome-extension-boilerplate`, `--from parcel`, or `--from rollup-chrome-extension`.)*

### Step 3: Generate types & run your extension

```bash
bunx extkit prepare
bunx extkit dev --open
```

`extkit prepare` generates `.extkit/types/` for `#imports` autocomplete, and `extkit dev --open` builds your extension and opens a browser with it loaded.

---

## Framework-Specific Notes

### Migrating from WXT

Most WXT projects work almost identically in `extkit`:

* **Check before migrating (optional):** Run `bunx extkit check-wxt .` to spot any Vite-only plugins and see 1-to-1 Bun equivalents.
* **Your `manifest` function is copied as you wrote it.** A `manifest` that is a function, or that reads `process.env` or a constant, goes into `extkit.config.ts` unchanged, together with the constants and imports it uses. Your `version` from `process.env.VERSION_OVERRIDE`, the dev-only `localhost` permissions (`env.command === "serve"` works, as in WXT) and the per-browser switches are decided when you build, not when you migrate. Types imported from `wxt` are not copied; the report lists them, so swap them for `ManifestEnv` from `extkitjs`.
* **Your own Vite plugins are described, and can be wrapped.** Each plugin in `vite: () => ({ plugins: [...] })` that extkit does not carry over is listed with where it is imported from, a guess at what it changes, and the line to add. Run `migrate --from wxt --write --wrap-vite-plugins` to have it added to `extkit.config.ts` inside `fromVitePlugin()`, with its import. Compare the build output afterwards: a Vite plugin that relies on hooks Bun does not have will not do the same.
* **`.output/` references are rewritten.** With `--write`, CI workflows, files in `scripts/`, and tests (`test/`, `tests/`, `__tests__/`, `e2e/`, `*.test.*`) that name `.output/` now name `dist/`. Docs and README files are listed with their line numbers, not edited.
* **Locale packing makes the background a module.** When the project has large locale files, the new config adds `packedLocalesPlugin()`. It writes each locale as a compressed string that is unpacked with a top-level `await`, and a classic service worker cannot do that, so the build makes the background a module (the build log says `background: module (the locale packer plugin needs a module)`). A module background starts a few milliseconds slower than a classic one. If that matters more than the smaller bundle, remove `packedLocalesPlugin()` from `extkit.config.ts`. See [Background script](/guide/essentials/configuration#background-script-classic-or-module).
* **Top-level code in `wxt.config.ts` is copied or reported.** A constant filled in by a later `if`/`else` (`let pkg; if (...) pkg = ...`) is copied with that block and what it needs. Other top-level statements that run code (a call such as `syncCapabilities(__dirname)`) are not copied; the migration lists each with its line number.
* **Test mocks follow the imports.** `mock.module("wxt/browser")`, `vi.mock`, `jest.mock`, `vi.importActual` and `require("wxt/...")` are rewritten like `import` lines, in `src/` and in `test/`, `tests/`, `__tests__/` and `e2e/` next to it.
* **`wxt.config.ts` & `entrypoints/`:** Kept compatible (`manifest`, `modules`, `hooks`, `publicDir`, `entrypointsDir`, `filterEntrypoints`, `outDirTemplate`, `webExt`).
* **Shadow DOM UI (`createShadowRootUi`):** Both WXT's `(ctx, options)` and `extkit`'s `(options)` signatures are supported. For `cssInjectionMode: "ui"`, import CSS with `?inline` and pass it via `css`:

```ts
import uiCss from "./style.css?inline";

const ui = createShadowRootUi({
  name: "my-widget",
  anchor: "#root",
  css: uiCss,
  onMount(container) { /* mount UI */ },
});
ui.mount();
```

* **Global `browser` in Chrome MV2 (`polyfill`):** If your code calls `globalThis.browser` without importing it, enable `polyfill: true` in `extkit.config.ts`:

```ts
export default defineConfig({
  polyfill: true,
});
```

### Migrating from Plasmo

`extkit` supports both **zero-move builds** (building your Plasmo folder as-is) and **full migration** (`--from plasmo --write`):

* **Content Script UI (CSUI):** `contents/*.tsx` exports like `config`, `getStyle`, `getInlineAnchor`, `getInlineAnchorList`, `getOverlayAnchor`, `getOverlayAnchorList`, `watchOverlayAnchor`, `getShadowHostId`, `mountShadowHost`, and `getRootContainer` are supported automatically.
* **Storage & Messaging:** `@plasmohq/storage`, `@plasmohq/messaging` (`sendToBackground`, `sendToContentScript`, `relay`, `sendToBackgroundViaRelay`, `useMessage`, `usePort`, `useMessageRelay`), `@plasmohq/persistent`, `@plasmohq/use-hashed-state`, `@plasmohq/selector`, and `@plasmohq/permission-ui` are mapped automatically.
* **`background/messages/*.ts` & `background/ports/*.ts`:** Auto-discovered and wired into the background worker.
* **Environment variables & multi-target builds:** `PLASMO_PUBLIC_*` variables are inlined at build time (and typed by `extkit prepare`), and `package.json#targets` (e.g. `["chrome-mv3", "firefox-mv2"]`) works with `extkit build`.
* **`.parcelrc` note:** If your project has a custom `.parcelrc`, `extkit` warns you to port custom Parcel transforms to `extkit.config.ts` `plugins`.

### Migrating from Extension.js

Always run `migrate --from extension --write` first so `extkit` converts your root `manifest.json`, `pages/`, and `scripts/` into `extkit.config.ts` and `entrypoints/`:

```bash
bunx extkitjs migrate . --from extension --write
bunx extkit dev --open
```

* **Custom folders:** If you prefer keeping custom `scripts/`, `pages/`, or `public/` folders, set `folders` in `extkit.config.ts`:

```ts
export default defineConfig({
  folders: { scripts: "scripts", pages: "pages", public: "public" },
});
```

* **Live session commands:** `extkit dev` runs a local control bridge so you can run `extkit reload`, `extkit logs`, `extkit eval`, `extkit navigate`, and `extkit storage` just like in Extension.js.
* **Custom Rspack config:** If `extension.config.*` contains custom Rspack hooks, `extkit` warns you so you can port them to `extkit.config.ts` `plugins` or set `bundler: "vite"`.

### Migrating from CRXJS or Vite Web Extension

```bash
# CRXJS
bunx extkitjs migrate . --from crxjs --write

# vite-plugin-web-extension
bunx extkitjs migrate . --from vite-web-extension --write
```

If you rely on a Vite-only plugin that doesn't have a Bun plugin equivalent yet, wrap it with `fromVitePlugin()` in `extkit.config.ts` or set `bundler: "vite"`.

---

## Troubleshooting

* **TypeScript complains about `#imports`:** Run `bunx extkit prepare` to regenerate `.extkit/types/imports.d.ts`.
* **Unclear what's wrong in your setup:** Run `bunx extkit doctor` - it checks your Bun version, browser executables, config, and generated types in one command.
* **Want to verify your migrated build matches your old output?** Run `bunx extkit parity <oldOutDir> <newOutDir>` to compare manifests and emitted files.

## See also

- [extkit migrate](/cli/migrate)
- [Compatibility Matrix (WXT / Plasmo / Extension.js)](/guide/compatibility-matrix)
- [Migration Case Studies](/guide/case-studies)
