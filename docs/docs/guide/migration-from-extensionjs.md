# Migrating from Extension.js

ExtKitJS can migrate **Extension.js** projects (including `extension.config.js`, `manifest.json`, relative HTML/script assets, and MV2 manifests) into `extkit.config.ts` + `entrypoints/`.

## Migrate in three commands

```bash
bunx extkitjs migrate . --from extension --dry-run   # read the changes first, nothing is written
bunx extkitjs migrate . --from extension --write
bun add -D extkitjs && bunx extkit prepare && bunx extkit dev --open
```

To upgrade a Manifest V2 project to Manifest V3 in the same run, add `--mv2-to-mv3` to the second command.

The same steps work for every tool: see [Migrating to ExtKitJS](/guide/migration-overview).

## What `extkit` Converts Automatically

* **`extension.config.js`:** Maps `browser` config (`chrome`, `firefox`, `edge`, `chromium`), `config` hooks, `commands`, `polyfill`, `define`, and `folders`.
* **Manifest & Assets:** Reads `manifest.json`, rewrites relative script/HTML asset paths into `entrypoints/`, and unwraps `export default` / async content scripts.
* **Content Script Hashing & Polyfills:** Preserves `hashContentScripts` and `webextension-polyfill` compatibility where configured.
* **Scripts:** Updates `package.json` scripts (`dev`, `build`, `start`, `zip`) to call `extkit`.

## Rspack / Webpack Plugins Note

Custom Rspack or Webpack loader rules in `extension.config.js` are flagged during migration. Standard JS/TS/CSS/React/Svelte/Vue/Tailwind transforms work natively in `extkit` without Webpack or Rspack.

## See also

- [extkit migrate](/cli/migrate)
- [Compatibility Matrix (WXT / Plasmo / Extension.js)](/guide/compatibility-matrix)
- [Migration Case Studies](/guide/case-studies)
