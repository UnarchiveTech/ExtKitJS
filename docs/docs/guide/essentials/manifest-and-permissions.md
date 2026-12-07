# Manifest & Permissions

`extkit` derives structural manifest fields from your `entrypoints/` and `public/` layout while leaving store-sensitive capabilities explicit.

## Generated vs. User-Declared Manifest Keys

| Category | Keys `extkit` Generates Automatically | Keys You Must Declare in `bunext.config.ts` |
| :--- | :--- | :--- |
| **Core Metadata** | `manifest_version`, fallback `name` / `version` / `description` from `package.json`, `default_locale` (when `_locales/` exists) | Store `name`, `short_name`, `author`, `homepage_url`, custom `version` |
| **Entrypoints & UI** | `background`, `action` (`browser_action` in MV2), `options_ui`, `side_panel` (`sidebar_action` in Firefox), `chrome_url_overrides.newtab`, `devtools_page`, `sandbox.pages`, `content_scripts` | Custom `action.default_title`, `commands`, `omnibox`, `chrome_settings_overrides` |
| **Assets & Security** | `icons` (from `Bun.Image` or `public/icons/*`), `web_accessible_resources` (from content-script asset imports & ESM content chunks), `'wasm-unsafe-eval'` CSP (when `.wasm` is bundled), `cross_origin_opener_policy` / `cross_origin_embedder_policy` (when `crossOriginIsolated: true`), `declarative_net_request` (from `*.dnr.ts`) | `host_permissions`, `optional_host_permissions`, `optional_permissions`, WAR entries for static `public/` files fetched by web pages |

## Permissions: Auto-Injected vs. Explicit

| Auto-Injected by `extkit` | Must Be Declared Manually in `manifest.permissions` |
| :--- | :--- |
| `declarativeNetRequest` (when `*.dnr.ts` is present, unless `declarativeNetRequestWithHostAccess` is already declared) | `storage`, `scripting`, `userScripts`, `sidePanel`, `tabs`, `activeTab`, `cookies`, `alarms`, `contextMenus`, `notifications`, `webRequest`, and all `host_permissions` |
| `offscreen` (when `entrypoints/offscreen.html` is present) | — |

*(Use `extkit audit` to detect missing or escalated permissions before store submission.)*

## MV2 vs. MV3 Manifest Key Matrix

| Feature / Field | Chrome / Edge MV3 | Firefox MV3 | Chrome / Firefox MV2 |
| :--- | :--- | :--- | :--- |
| **`background`** | `{ service_worker: "background.js", type: "module" }` | `{ scripts: ["background.js"], type: "module" }` (no `service_worker`) | `{ scripts: ["background.js"], persistent: false }` (IIFE on Chrome) |
| **`content_scripts[].world`** | Supported (`"ISOLATED"` \| `"MAIN"`) | Supported (`"ISOLATED"` \| `"MAIN"`) | **Stripped** (MV3-only) |
| **`match_origin_as_fallback`** | Supported | Supported | **Stripped** (MV3-only) |
| **WASM CSP (`'wasm-unsafe-eval'`)** | Object CSP: `{ extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" }` | Object CSP: `{ extension_pages: ... }` | String CSP: `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"` |
| **Side Panel** | `side_panel.default_path` | `sidebar_action.default_panel` *(stripped on `firefox-android`)* | `sidebar_action.default_panel` *(stripped on `firefox-android`)* |
