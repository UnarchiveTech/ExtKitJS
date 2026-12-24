# Migrating to `extkit`

> Full, authoritative guides live in [`docs/docs/guide/migration-from-wxt.md`](docs/docs/guide/migration-from-wxt.md), [`docs/docs/guide/compatibility-matrix.md`](docs/docs/guide/compatibility-matrix.md), and [`docs/docs/guide/essentials/manifest-and-permissions.md`](docs/docs/guide/essentials/manifest-and-permissions.md).

## 1. Check Readiness First
Run the migration blocker scanner on your existing WXT repository:

```bash
bunx extkitjs check-wxt ./my-wxt-extension
```

## 2. Config Mapping (`wxt.config.ts` → `extkit.config.ts` / `.jsonc` / `.toml`)
* `defineConfig({ manifest: { ... } })` maps directly to `extkit.config.ts` (or `extkit.config.jsonc` / `extkit.config.toml`).
* Entrypoint conventions (`entrypoints/background.ts`, `entrypoints/content.ts`, `entrypoints/*.content.ts`, `entrypoints/*.content/index.ts`, `entrypoints/popup.html`, `entrypoints/options.html`, `entrypoints/sidepanel.html`) work out of the box.

## 3. Runtime Helpers
* `defineBackground`, `defineContentScript`, `createShadowRootUi`, `splitShadowRootCss`
* `defineAgentTool` (W3C WebMCP `navigator.modelContext`)
* `defineNetRules` (compile-time DNR JSON rulesets via `entrypoints/*.dnr.ts`)
* `registerRpcService` / `createRpcClient` (typed cross-context messaging)

## 4. Automated Migration (`WXT`, `Plasmo`, `Extension.js`, `CRXJS`)
`extkit migrate` defaults to a safe dry-run and auto-detects WXT, Plasmo, Extension.js, or CRXJS (including monorepo sub-packages like `apps/extension/`). Pass `--write` to apply changes and `--verify` to run `prepare`, `build`, and `parity` in one command:

```bash
bunx extkitjs migrate ./my-extension                        # dry-run preview
bunx extkitjs migrate ./my-extension --write --verify       # migrate + prepare + build + parity
bunx extkitjs migrate ./my-extension --from wxt --write
bunx extkitjs migrate ./my-extension --from plasmo --write
bunx extkitjs migrate ./my-extension --from extension --write
bunx extkitjs migrate ./my-extension --from crxjs --write
```

Compare your previous build output against `extkit` output:

```bash
bunx extkitjs parity .output/chrome-mv3 .extension/chrome-mv3
bunx extkitjs smoke .extension/chrome-mv3
```

### Zero-Move Plasmo Compatibility
`extkit build` also works directly on untouched Plasmo projects (`"plasmo"` in `package.json`):
* **Root/`src/` UI & CSUI entrypoints:** `popup.tsx`, `options.tsx`, `background.ts`, `contents/*.tsx` (`export const config`), `tabs/*`, `sandboxes/*`
* **Zero-HTML UI entrypoints:** `popup.tsx`, `options.ts`, `sidepanel.vue`, `newtab.svelte` auto-mount without boilerplate HTML
* **Hooks & Storage:** `useStorage` from `extkitjs/react` (accepts both `StorageItem<T>` and Plasmo string keys) + shims for `@plasmohq/storage`, `@plasmohq/storage/hook`, `@plasmohq/messaging`
* **Parcel schemes & env:** `data-text:`, `data-base64:`, `~/` / `~assets/` aliases, `PLASMO_PUBLIC_*` env defines, and `package.json#manifest`

## 5. Store Audit & Packaging
```bash
bunx extkitjs audit --reviewer-notes
bunx extkitjs pack --from-build .extension/chrome-mv3
bunx extkitjs pack --browser firefox --mv 3
```
