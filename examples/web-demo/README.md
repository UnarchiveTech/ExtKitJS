# Sharing Extension UI with a Website Preview

This example builds the same popup UI (`entrypoints/popup.html` + `entrypoints/popup.ts`) both as a Chrome extension and as a static website preview (`dist/web-demo/`).

## Build

```bash
bun run scripts/build-web-demo.ts
```

## Asset Paths & API Boundaries

- **Asset URLs:** In an extension, `chrome.runtime.getURL("icon.png")` resolves to `chrome-extension://<id>/icon.png`. In `src/web-adapter.ts`, `runtime.getURL` maps to relative `./icon.png` so static hosting works at any base path.
- **What works in a web preview:** UI rendering, `storage.local` / `storage.sync` (in-memory via `createFakeBrowserApi()`), `i18n`, and local component state.
- **What cannot run in a web page:** Cross-origin `host_permissions` fetches, `cookies`, `tabs`, `scripting`, `declarativeNetRequest`, `ISOLATED`/`MAIN` content scripts, and MV3 background service workers.
