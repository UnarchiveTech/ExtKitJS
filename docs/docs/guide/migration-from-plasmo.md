# Migrating from Plasmo

ExtKitJS supports both **zero-move Plasmo builds** (building an untouched Plasmo repository directly) and **full automated migration** to `entrypoints/` + `extkit.config.ts`.

## Migrate in three commands

```bash
bunx extkitjs migrate . --from plasmo --dry-run   # read the changes first, nothing is written
bunx extkitjs migrate . --from plasmo --write
bun add -D extkitjs && bunx extkit prepare && bunx extkit dev --open
```

The same steps work for every tool: see [Migrating to ExtKitJS](/guide/migration-overview).

## What `extkit` Converts Automatically

* **Entrypoints:** Moves `popup.tsx`, `options.tsx`, `sidepanel.tsx`, `newtab.tsx`, `devtools.tsx`, `background.ts`, and `contents/*` into `entrypoints/`.
* **Environment values in the manifest:** a `$NAME` in a `package.json` manifest string becomes `process.env.NAME` in the generated `extkit.config.ts`, read when you build (Bun loads `.env`, `.env.local` and `.env.<NODE_ENV>` first), so a production build does not carry development values. A value that is only one variable is left out of the manifest when it is not set.
* **Content Script UI (CSUI):** Wraps Plasmo CSUI exports (`config`, `getStyle`, `getInlineAnchor`, `getInlineAnchorList`, `getOverlayAnchor`, `getOverlayAnchorList`, `mountShadowHost`, `render`) with `extkit`'s Shadow DOM runtime.
* **Messaging & Ports:** Rewrites `@plasmohq/messaging` (`sendToBackground`, `sendToContentScript`, `sendToBackgroundViaExtension`, `relayMessage`, `useMessage`, `usePort`) and `background/ports/*.ts` handlers.
* **Storage & Hooks:** Maps `@plasmohq/storage` (`Storage`, `SecureStorage`, `useStorage`) and `@plasmohq/persistent` to `extkitjs/storage` and `extkitjs/react`.
* **Environment variables:** Maps `PLASMO_PUBLIC_*` variables and generates `.d.ts` declarations.
* **Manifest & Targets:** Converts `package.json#manifest` and `plasmo` target flags (`chrome-mv3`, `firefox-mv2`, `firefox-mv3`, `edge-mv3`, `safari-mv3`) into `extkit.config.ts`.

## `.parcelrc` Note

Custom Parcel transformers or optimizers in `.parcelrc` are not executed by `Bun.build()`. `extkit` logs a warning if `.parcelrc` is detected so you can port any custom transforms to `extkit.config.ts` plugins (or use `fromRollupPlugin` / `fromEsbuildPlugin`).

## See also

- [extkit migrate](/cli/migrate)
- [Compatibility Matrix (WXT / Plasmo / Extension.js)](/guide/compatibility-matrix)
- [Migration Case Studies](/guide/case-studies)
