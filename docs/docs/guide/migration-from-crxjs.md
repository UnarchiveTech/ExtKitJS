# Migrating from CRXJS, Vite Web Extension, or Bedframe

ExtKitJS provides dedicated migrators for **CRXJS** (`@crxjs/vite-plugin`), **vite-plugin-web-extension**, and **Bedframe**.

## 3-Step Automated Migration

### 1. Preview changes (`--dry-run`)

Pick the flag matching your current setup (`--from crxjs`, `--from vite-web-extension`, or `--from bedframe`):

```bash
bunx extkitjs migrate . --from crxjs --dry-run
```

### 2. Apply migration (`--write`)

```bash
bunx extkitjs migrate . --from crxjs --write
bun add -D extkitjs
```

Add `--mv2-to-mv3` if you are upgrading from Manifest V2 to Manifest V3 at the same time.

### 3. Generate types and run

```bash
bunx extkit prepare
bunx extkit dev --open
```

## Framework-Specific Highlights

### CRXJS (`--from crxjs`)
* Evaluates `manifest.config.ts` / `manifest.json` and `vite.config.ts`.
* Supports CRXJS-style `?script` and `?script&module` dynamic scripting imports natively in `Bun.build()`.
* Rewrites `vite` / `crx` scripts in `package.json` to `extkit`.

### Vite Web Extension (`--from vite-web-extension`)
* Extracts manifest and entrypoint paths from `vite.config.ts` (`webExtension({ manifest })`) and maps them to `extkit.config.ts` + `entrypoints/`.
* Existing Vite plugins can be bridged with `fromVitePlugin()`, `fromRollupPlugin()`, `fromRolldownPlugin()`, or `fromEsbuildPlugin()`, or run under `bundler: "vite"`.

### Bedframe (`--from bedframe`)
* Converts Bedframe's `bedframe.config.ts` and multi-browser manifest definitions into `extkit.config.ts` target overrides.
