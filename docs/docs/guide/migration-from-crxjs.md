# Migrating from CRXJS, Vite Web Extension, or Bedframe

ExtKitJS provides dedicated migrators for **CRXJS** (`@crxjs/vite-plugin`), **vite-plugin-web-extension**, and **Bedframe**.

## Migrate in three commands

Use the flag for your setup (`--from crxjs`, `--from vite-web-extension`, `--from bedframe`, `--from webextension-toolbox`, `--from chrome-extension-boilerplate`, `--from parcel`, or `--from rollup-chrome-extension`):

```bash
bunx extkitjs migrate . --from crxjs --dry-run   # read the changes first, nothing is written
bunx extkitjs migrate . --from crxjs --write
bun add -D extkitjs && bunx extkit prepare && bunx extkit dev --open
```

Add `--mv2-to-mv3` to the second command to upgrade from Manifest V2 to V3 in the same run.

The same steps work for every tool: see [Migrating to ExtKitJS](/guide/migration-overview).

## Framework-Specific Highlights

### CRXJS (`--from crxjs`)
* Evaluates `manifest.config.ts` / `manifest.json` and `vite.config.ts`.
* Supports CRXJS-style `?script` and `?script&module` dynamic scripting imports natively in `Bun.build()`.
* Rewrites `vite` / `crx` scripts in `package.json` to `extkit`.

### Vite Web Extension (`--from vite-web-extension`)
* Extracts manifest and entrypoint paths from `vite.config.ts` (`webExtension({ manifest })`) and maps them to `extkit.config.ts` + `entrypoints/`.
* Resolves the plugin's `{{chrome}}.` / `{{mv3}}.` prefixes on keys and array items to the Chrome build; other browsers' entries (`{{firefox}}.<all_urls>`) are reported, not applied.
* Fills `name`, `version` and `description` from `package.json` (the usual `generateManifest`), copies `src/public` to `public/` when Vite's `root` is `src`, and turns `TARGET=firefox vite` scripts into `extkit dev -b firefox`.
* Reports plugin options with no automatic equivalent (`additionalInputs`, `webExtConfig`, `htmlViteConfig`, `scriptViteConfig`).
* Existing Vite plugins can be bridged with `fromVitePlugin()`, `fromRollupPlugin()`, `fromRolldownPlugin()`, or `fromEsbuildPlugin()`, or run under `bundler: "vite"`.

### Bedframe (`--from bedframe`)
* Evaluates `src/manifests/chrome.ts` (built from `base.manifest.ts`) and resolves its paths against `src/`, Bedframe's Vite root. Pages that only `bedframe.config.ts` lists, such as an overlay's iframe page, stay as unlisted pages.
* Reports how the other browsers' manifests differ from Chrome's, page URLs built by hand (`getURL('pages/main.html')`) that now point at renamed pages, and the `unfonts.css` import. That import is an unplugin-fonts virtual module that does not exist outside Vite, so the migration generates `src/assets/fonts/unfonts.css` with `@font-face` rules for the font files in `src/assets/fonts` (family from the folder name, weight and italic from the file name) and points the imports at it.
* Rewrites `bedframe build|dev|zip|publish` scripts to `extkit`.

### webextension-toolbox (`--from webextension-toolbox`)
* Reads `app/manifest.json` (or the `src` set in `.webextensiontoolboxrc`) and resolves `__chrome__key` / `__chrome|opera__key` vendor keys to the Chrome build. Keys for other vendors are reported so you can port them with `manifest: ({ browser }) => ...`.
* Fills `name`, `version` and `description` from `package.json`, as webextension-toolbox does, and copies `_locales/` to `public/`.
* Replaces `process.env.VENDOR` with `import.meta.env.BROWSER`, and rewrites `webextension-toolbox dev|build <vendor>` scripts to `extkit dev|build [-b vendor]`.

### rollup-plugin-chrome-extension (`--from rollup-chrome-extension`, alias `rollup`)
* The manifest is the Rollup `input` (read from the config, else `src/manifest.json`, `manifest.json`, `manifest.ts`); a `manifest.ts` is evaluated. Its paths name source files, so scripts and pages become entrypoints as they are.
* The plugin added permissions by scanning the bundle for `chrome.<api>` calls. The migration does the same over your source and writes them into the manifest (reported, so you can prune), and honours `"!name"` exclusions.
* Fills `name`, `version` and `description` from `package.json`, copies `_locales` and the files `web_accessible_resources` globs match to `public/`, and rewrites `rollup -c` / `rollup -c -w` to `extkit build` / `extkit dev`.
* Reported, not migrated: `extendManifest`, `browserPolyfill`, `publicKey`, `dynamicImportWrapper`, and the other Rollup plugins in your config.

### Parcel (`--from parcel`)
* Finds the manifest the `parcel build|watch|serve <manifest.json>` script builds (else `src/manifest.json`, then `manifest.json`). Parcel's manifest names source files, so `background.ts`, `popup/index.html` and content-script `.ts` files become entrypoints as they are.
* Copies `_locales` and the assets that `web_accessible_resources` globs match to `public/`, as Parcel did on its own.
* Rewrites `parcel build|watch|serve` scripts to `extkit build|dev`. Flags that chose the output folder, port, target or public URL are dropped and listed.
* Reported, not migrated: Sass/Less/Stylus files, a `.parcelrc` with custom transformers or resolvers, and the `alias`, `targets` and `browserslist` keys in `package.json`.

### chrome-extension-boilerplate-react-vite (`--from chrome-extension-boilerplate`, alias `boilerplate`)
* Evaluates `chrome-extension/manifest.ts` and maps each build output it lists (`popup/index.html`, `content/all.iife.js`, `background.js`) back to the source it was built from. The pages stay in `pages/`; `entrypoints/*.html` point at them. Pages the manifest does not list (the devtools panel) become `entrypoints/<name>/index.html`, so the path your code opens them by keeps working.
* Turns `packages/*` into Bun workspaces that resolve to source (the originals only resolve after a turbo build), rewrites each page's `@src/` alias to relative imports, and merges the pages' own dependencies into the root `package.json`. `pnpm-workspace.yaml` and `pnpm-lock.yaml` are removed; Bun writes its own lockfile.
* Copies `chrome-extension/public`, each page's `public/` (to `public/<page>/`, where Vite put it) and the i18n locales (to `public/_locales`).
* The pages' Tailwind v3 setup (`@tailwind` directives, a `tailwind.config.ts` per page, the shared preset) builds as it is. Not migrated, and reported: Sass (ExtKitJS compiles plain CSS), `pages/content-runtime` scripts injected with `chrome.scripting.executeScript`, and the Vite/turbo tooling you can delete once the build works.
* A custom webpack config (`-c`) cannot be carried over; the migration points it out.

## See also

- [extkit migrate](/cli/migrate)
- [Compatibility Matrix (WXT / Plasmo / Extension.js)](/guide/compatibility-matrix)
- [Migration Case Studies](/guide/case-studies)
