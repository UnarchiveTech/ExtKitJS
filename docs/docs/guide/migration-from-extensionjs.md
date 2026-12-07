# Migrating from Extension.js

ExtKitJS can migrate **Extension.js** projects (including `extension.config.js`, `manifest.json`, relative HTML/script assets, and MV2 manifests) into `extkit.config.ts` + `entrypoints/`.

## 3-Step Automated Migration

### 1. Preview changes (`--dry-run`)

```bash
bunx extkitjs migrate . --from extension --dry-run
```

### 2. Apply migration (`--write`)

```bash
bunx extkitjs migrate . --from extension --write
bun add -D extkitjs
```

To upgrade a Manifest V2 project to Manifest V3 during migration, add `--mv2-to-mv3`:

```bash
bunx extkitjs migrate . --from extension --mv2-to-mv3 --write
```

### 3. Generate types and run

```bash
bunx extkit prepare
bunx extkit dev --open
```

## What `extkit` Converts Automatically

* **`extension.config.js`:** Maps `browser` config (`chrome`, `firefox`, `edge`, `chromium`), `config` hooks, `commands`, `polyfill`, `define`, and `folders`.
* **Manifest & Assets:** Reads `manifest.json`, rewrites relative script/HTML asset paths into `entrypoints/`, and unwraps `export default` / async content scripts.
* **Content Script Hashing & Polyfills:** Preserves `hashContentScripts` and `webextension-polyfill` compatibility where configured.
* **Scripts:** Updates `package.json` scripts (`dev`, `build`, `start`, `zip`) to call `extkit`.

## Rspack / Webpack Plugins Note

Custom Rspack or Webpack loader rules in `extension.config.js` are flagged during migration. Standard JS/TS/CSS/React/Svelte/Vue/Tailwind transforms work natively in `extkit` without Webpack or Rspack.
