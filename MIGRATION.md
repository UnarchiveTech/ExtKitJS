# Migrating to `extkit`

> Full, authoritative guides live in [`docs/docs/guide/migration-from-wxt.md`](https://docs.extkitjs.dev/guide/migration-from-wxt), [`docs/docs/guide/compatibility-matrix.md`](https://docs.extkitjs.dev/guide/compatibility-matrix), and [`docs/docs/guide/essentials/manifest-and-permissions.md`](https://docs.extkitjs.dev/guide/essentials/manifest-and-permissions).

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

## 4. Automated Migration
`extkit migrate` reads from ten tools: WXT, Plasmo, Extension.js, CRXJS, Vite Web Extension, Bedframe, webextension-toolbox, rollup-plugin-chrome-extension, Parcel and chrome-extension-boilerplate-react-vite (the [migration overview](https://docs.extkitjs.dev/guide/migration-overview) lists the `--from` flag of each). It auto-detects the tool, including in monorepo sub-packages like `apps/extension/`. Without `--write` it only shows what it would do, so `--dry-run` is optional. Pass `--write` to apply changes and `--verify` to run `prepare`, `build`, and `parity` in one command:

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
bunx extkitjs parity .output/chrome-mv3 dist/chrome-mv3
bunx extkitjs smoke dist/chrome-mv3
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
bunx extkitjs pack --from-build dist/chrome-mv3
bunx extkitjs pack --browser firefox --mv 3
```
