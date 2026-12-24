# Manifest & Permissions

`extkit` derives structural manifest fields from your `entrypoints/` and `public/` layout while leaving store-sensitive capabilities explicit.

## Generated vs. User-Declared Manifest Keys

| Category | Keys `extkit` Generates Automatically | Keys You Must Declare in `extkit.config.ts` |
| :--- | :--- | :--- |
| **Core Metadata** | `manifest_version`, fallback `name` / `version` / `description` from `package.json`, `default_locale` (when `_locales/` exists) | Store `name`, `short_name`, `author`, `homepage_url`, custom `version` |
| **Entrypoints & UI** | `background`, `action` (`browser_action` in MV2), `options_ui`, `side_panel` (`sidebar_action` in Firefox), `chrome_url_overrides.newtab`, `devtools_page`, `sandbox.pages`, `content_scripts` | Custom `action.default_title`, `commands`, `omnibox`, `chrome_settings_overrides` |
| **Assets & Security** | `icons` (from `Bun.Image` or `public/icons/*`), `web_accessible_resources` (from content-script asset imports & ESM content chunks), `'wasm-unsafe-eval'` CSP (when `.wasm` is bundled), `cross_origin_opener_policy` / `cross_origin_embedder_policy` (when `crossOriginIsolated: true`), `declarative_net_request` (from `*.dnr.ts`) | `host_permissions`, `optional_host_permissions`, `optional_permissions`, WAR entries for static `public/` files fetched by web pages |

## Permissions: Auto-Injected vs. Explicit

| Auto-Injected by `extkit` | Must Be Declared Manually in `manifest.permissions` |
| :--- | :--- |
| `declarativeNetRequest` (when `*.dnr.ts` is present, unless `declarativeNetRequestWithHostAccess` is already declared) | `storage`, `scripting`, `userScripts`, `publicSuffix` (Firefox 153+), `sidePanel`, `tabs`, `activeTab`, `cookies`, `alarms`, `contextMenus`, `notifications`, `webRequest`, and all `host_permissions` |
| `offscreen` (when `entrypoints/offscreen.html` is present) | - |

*(Use `extkit audit` to detect missing or escalated permissions before store submission.)*

## Host access in Firefox MV3

In Manifest V3, most browsers treat `host_permissions` as optional: users can grant or revoke them per site. From Firefox 127 the install prompt lists the hosts from `host_permissions` and from content script `matches`, but an update that adds new hosts does not show them to the user (Firefox bug 1893232). MDN does not say whether Firefox grants these hosts automatically at install, so do not assume it. Check at runtime, and ask when a host is missing:

```ts
const origins = ["https://example.com/*"];
if (!(await browser.permissions.contains({ origins }))) {
  // Explain why first, then call this from a user gesture, such as a click.
  await browser.permissions.request({ origins });
}
```

Two Firefox details to keep in mind when you test:

- **Ports are ignored.** Firefox does not support a port in a match pattern, so `http://localhost:3000/*` never matches there. Use `http://localhost/*`, which matches any port. `extkit audit` reports this as [`FIREFOX_MATCH_PATTERN_PORT`](/guide/essentials/finding-codes#firefox-match-pattern-port-warn).
- **Check the grant when a content script does nothing.** A content script on a host the extension has no access to is not injected, and Firefox does not log an error. `permissions.contains` and the extension's Permissions tab in `about:addons` show what is granted.

Sources: MDN [`host_permissions`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/host_permissions) and [Match patterns](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Match_patterns).

## MV2 vs. MV3 Manifest Key Matrix

| Feature / Field | Chrome / Edge MV3 | Firefox MV3 | Chrome / Firefox MV2 |
| :--- | :--- | :--- | :--- |
| **`background`** | `{ service_worker: "background.js", type: "module" }` | `{ scripts: ["background.js"], type: "module" }` (no `service_worker`) | `{ scripts: ["background.js"], persistent: false }` (IIFE on Chrome) |
| **`content_scripts[].world`** | Supported (`"ISOLATED"` \| `"MAIN"`) | Supported (`"ISOLATED"` \| `"MAIN"`) | **Stripped** (MV3-only) |
| **`match_origin_as_fallback`** | Supported | Supported | **Stripped** (MV3-only) |
| **WASM CSP (`'wasm-unsafe-eval'`)** | Object CSP: `{ extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" }` | Object CSP: `{ extension_pages: ... }` | String CSP: `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"` |
| **Side Panel** | `side_panel.default_path` | `sidebar_action.default_panel` *(stripped on `firefox-android`)* | `sidebar_action.default_panel` *(stripped on `firefox-android`)* |

## See also

- [Entrypoints & Manifest](/guide/essentials/entrypoints)
- [Build Checks](/guide/essentials/build-checks)
- [Finding Codes](/guide/essentials/finding-codes)
- [Target Browsers & Manifest Versions](/guide/essentials/target-browsers)
