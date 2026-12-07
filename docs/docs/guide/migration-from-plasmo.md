# Migrating from Plasmo

ExtKitJS supports both **zero-move Plasmo builds** (building an untouched Plasmo repository directly) and **full automated migration** to `entrypoints/` + `extkit.config.ts`.

## 3-Step Automated Migration

### 1. Preview changes (`--dry-run`)

```bash
bunx extkitjs migrate . --from plasmo --dry-run
```

### 2. Apply migration (`--write`)

```bash
bunx extkitjs migrate . --from plasmo --write
bun add -D extkitjs
```

### 3. Generate types and run

```bash
bunx extkit prepare
bunx extkit dev --open
```

## What `extkit` Converts Automatically

* **Entrypoints:** Moves `popup.tsx`, `options.tsx`, `sidepanel.tsx`, `newtab.tsx`, `devtools.tsx`, `background.ts`, and `contents/*` into `entrypoints/`.
* **Content Script UI (CSUI):** Wraps Plasmo CSUI exports (`config`, `getStyle`, `getInlineAnchor`, `getInlineAnchorList`, `getOverlayAnchor`, `getOverlayAnchorList`, `mountShadowHost`, `render`) with `extkit`'s Shadow DOM runtime.
* **Messaging & Ports:** Rewrites `@plasmohq/messaging` (`sendToBackground`, `sendToContentScript`, `sendToBackgroundViaExtension`, `relayMessage`, `useMessage`, `usePort`) and `background/ports/*.ts` handlers.
* **Storage & Hooks:** Maps `@plasmohq/storage` (`Storage`, `SecureStorage`, `useStorage`) and `@plasmohq/persistent` to `extkitjs/storage` and `extkitjs/react`.
* **Environment variables:** Maps `PLASMO_PUBLIC_*` variables and generates `.d.ts` declarations.
* **Manifest & Targets:** Converts `package.json#manifest` and `plasmo` target flags (`chrome-mv3`, `firefox-mv2`, `firefox-mv3`, `edge-mv3`, `safari-mv3`) into `extkit.config.ts`.

## `.parcelrc` Note

Custom Parcel transformers or optimizers in `.parcelrc` are not executed by `Bun.build()`. `extkit` logs a warning if `.parcelrc` is detected so you can port any custom transforms to `extkit.config.ts` plugins (or use `fromRollupPlugin` / `fromEsbuildPlugin`).
