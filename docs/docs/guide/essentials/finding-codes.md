# Finding Codes

Reference for every code `extkit audit` can emit and every check `extkit doctor` reports, with what causes it and how to clear it.

```bash
bunx extkitjs audit --json          # findings: [{ level, code, message, file? }]
bunx extkitjs doctor --json         # checks:   [{ name, status, message, fix? }]
```

- **`error`** fails `extkit audit` and blocks both `extkit pack` and `extkit publish`.
- **`warn`** fails only with `audit --strict`; unresolved permission escalation also blocks pack and publish.
- **`info`** never fails.
- Doctor checks are `pass`, `warn` or `fail`; only `fail` makes `extkit doctor` exit non-zero.

`src/quality/index.ts` and `src/quality/store-risk.ts` currently emit **57** distinct codes. **15** of them can block `pack` or `publish`; the other 42 are advisory and never stop a release.

The audit reads the built `manifest.json` when one exists (otherwise the config manifest), scans source files for API use, and validates the manifest schema. API detection strips comments and string literals, but the `eval` and remote-URL checks run on the raw file text - a mention inside a comment or string can still trigger them. Wrapper code the scanner cannot see through (for example `const { tabs } = browser` re-exported from another module) is reported conservatively.

## What blocks pack and publish

`pack` audits the freshly built manifest (`--from-build` reads that directory); `publish` audits the archive it is about to upload. Both print the JSON audit report and exit `1` with either `blocked due to audit errors` or `blocked due to permission escalation`.

| Code | Level | Blocks |
| :--- | :--- | :--- |
| `MV3_EVAL_BLOCKED` | error | pack + publish |
| `CSP_UNSAFE_EVAL` | error | pack + publish |
| `NO_ENTRYPOINTS` | error | pack + publish |
| `HOST_PERMISSION_ESCALATION` | error | pack + publish |
| `MISSING_DEFAULT_LOCALE` | error | pack + publish |
| `MISSING_MANIFEST_MSG_KEY` | error | pack + publish |
| `MISSING_DESCRIPTION` | error on Safari, warn elsewhere | pack + publish on Safari |
| `MV2_INVALID_ACTION` | error | pack + publish |
| `MV2_INVALID_HOST_PERMISSIONS` | error | pack + publish |
| `INVALID_WAR_SHAPE` | error | pack + publish |
| `INVALID_COMMAND_SHORTCUT` | error | pack + publish |
| `INVALID_EXTERNALLY_CONNECTABLE` | error | pack + publish |
| `INVALID_OAUTH2` | error | pack + publish |
| `MISSING_ARCHIVE_MANIFEST` | error | publish (archive audit) |
| `INVALID_ARCHIVE_MANIFEST` | error | publish (archive audit) |
| `PERMISSION_ESCALATION` | warn | pack + publish when the previous manifest shows the new permission |
| `FIREFOX_UNSUPPORTED_PERMISSION` | warn | nothing |
| `FIREFOX_USERSCRIPTS_OPTIONAL` | warn | nothing |
| `FIREFOX_MATCH_PATTERN_PORT` | warn | nothing |
| `FIREFOX_FILE_ACCESS` | warn | nothing |

- `--allow-escalation` is the only override. It removes `PERMISSION_ESCALATION` and `HOST_PERMISSION_ESCALATION` from the blocking set and skips the `escalatedPermissions` check.
- `--strict` only affects `extkit audit`. Other warnings - store character limits, screenshot sizes, target compatibility, locale parity, unused permissions - never block pack or publish.
- `info` findings never block anything.

## Source scan

### `ANDROID_UNSUPPORTED_API` - warn

**Cause:** the target is `firefox-android` and the source references `sidePanel`, `sidebarAction`, `windows`, `commands`, `devtools` or `omnibox`, which Firefox for Android does not implement.

**Fix:** feature-detect before calling, move sidebar UI to `sidebar_action`, or build a desktop target (`--browser firefox`).

### `MV3_EVAL_BLOCKED` - error

**Cause:** the file contains `eval(` or `new Function(`. MV3's content security policy forbids dynamic code in extension pages and the service worker.

**Fix:** replace dynamic evaluation with static code (`JSON.parse`, lookup tables, function maps). If it is genuinely required, isolate it in a `sandbox` entrypoint, which cannot use extension APIs.

### `REMOTE_SCRIPT_URL` - warn

**Cause:** the raw source contains an `http(s)://…js` URL. Chrome Web Store rejects extensions that load remotely hosted executable code.

**Fix:** bundle the script into the extension and fetch only data (JSON, images) from remote origins.

### `SW_NON_TOPLEVEL_LISTENER` - warn

**Cause:** an MV3 background file registers a `browser.*` / `chrome.*` event listener inside a `setTimeout`/`setInterval` callback, or after an `await` inside an async function. Chrome can terminate the worker before registration runs, so the event is missed.

**Fix:** register listeners synchronously at module top level and do async work inside the listener. The check is heuristic; confirm each flagged site.

## Permissions

### `MISSING_PERMISSION` - error

**Cause:** source calls `chrome.<api>` / `browser.<api>` (read from the syntax tree, so aliases, `globalThis.chrome`, `chrome["api"]` and `const { api } = chrome` are followed) but neither `permissions` nor `optional_permissions` has the permission it needs. The call fails at runtime without it, so `extkit build` stops. The message names the call, file and line.

**Fix:** add the permission under `manifest.permissions`, or run `extkit doctor --fix` / `extkit audit --fix` when the config has a static permissions array. To build anyway, set `checks.failOn: []`. Usage hidden behind a wrapper is not detected.

### `MAYBE_MISSING_PERMISSION` - warn

**Cause:** `tabs.query`, `tabs.get`, `tabs.getCurrent` or `tabs.onUpdated` is used without `tabs`. They work, but Chrome hides each tab's `url`, `title` and `favIconUrl`.

**Fix:** add `tabs` if you read those fields; `activeTab` is narrower for a click-triggered action.

### `HOST_PERMISSION_SUGGESTED` - info

**Cause:** a background or extension page calls `fetch("https://…")` with a literal address that no `host_permissions`, `optional_host_permissions` or `<all_urls>` covers. Content scripts and localhost are skipped. Servers that send CORS headers work without a permission, so this is a hint.

**Fix:** if the request fails with a CORS error, add the pattern the message gives to `host_permissions` (or `optional_host_permissions` and request it when needed).

### `NEW_INSTALL_WARNING` - warn

**Cause:** compared with the last published manifest, this build adds an install warning (a permission or host that shows a line in Chrome's prompt). Chrome turns the extension off for existing users until they accept.

**Fix:** move the permission or host to `optional_permissions` / `optional_host_permissions`, or narrow the host. See [Build checks](/guide/essentials/build-checks).

### `VERSION_NOT_INCREASED` - warn

**Cause:** the manifest `version` is not higher than the last published one, so the store refuses the upload.

**Fix:** raise `version`.

### `LARGE_CONTENT_SCRIPT` - warn

**Cause:** a content script is over `checks.contentScriptKb` (default 100 KB). It is downloaded and parsed on every page that matches.

**Fix:** load the heavy part with `import()` when needed, do the work in the background, or raise the limit.

### `LARGE_BACKGROUND` - warn

**Cause:** the background script is over `checks.backgroundKb` (default 300 KB). The browser parses a service worker again each time it wakes it.

**Fix:** load rarely used code with `import()` inside the handler that needs it, drop heavy libraries from the background, or raise the limit.

### `LARGE_PAGE` - warn

**Cause:** an extension page loads more than `checks.pageKb` (default 500 KB) of JavaScript, shared chunks included. It is downloaded and run each time the page opens.

**Fix:** split the heavy part with `import()` so the page shows first, or raise the limit.

### `HEAVY_DEPENDENCY` - info

**Cause:** a content script bundles 10 KB or more of a package with a lighter common alternative (moment, lodash, jquery, axios, rxjs, core-js).

**Fix:** switch to the option the message names, or import only what you use.

### `DUPLICATE_DEPENDENCY` - warn

**Cause:** one package is bundled from two install paths into the same content script.

**Fix:** make the versions agree, or add an `overrides` entry in `package.json`.

### `UNUSED_PERMISSION` - info

**Cause:** a permission is declared but no direct API call was found.

**Fix:** remove it to keep the manifest least-privileged, or keep it when access happens through a wrapper or imported library the scan cannot follow.

### `SENSITIVE_PERMISSION` - warn

**Cause:** `permissions` has one that store reviewers ask about: `debugger`, `nativeMessaging`, `history`, `cookies`, `webRequestBlocking`, `management`, `proxy`, `pageCapture`, `tabCapture`, `desktopCapture` or `clipboardRead`. The message says what the permission allows, and when no call that needs it was found in the code. Permissions under `optional_permissions` are not reported.

**Fix:** keep it only if the extension cannot work without it, write the reason in the store's permission justification, or move it to `optional_permissions` and request it when the user needs the feature.

### `BROAD_HOST_ACCESS` - warn

**Cause:** `host_permissions` (or `permissions`, where MV2 keeps host patterns) has `<all_urls>`, `*://*/*`, `http://*/*` or `https://*/*`, or a content script matches one of them (this is reported once, for the manifest first). Stores show users a broad access warning and review these extensions more slowly.

**Fix:** list only the sites the extension needs, use `activeTab` for pages the user clicks on, or move the broad pattern to `optional_host_permissions`.

### `BROAD_EXTERNALLY_CONNECTABLE` - warn

**Cause:** `externally_connectable.matches` has a pattern that covers every website, so any site can send messages to the extension.

**Fix:** list only the sites that need to talk to the extension, and check the sender in `onMessageExternal`.

### `TABS_PERMISSION_NARROWER` - info

**Cause:** `tabs` is declared, but every `chrome.tabs` use found in the code works without it. The permission is only needed to read a tab's `url`, `title` or `favIconUrl`, and it shows users a browsing-history warning.

**Fix:** remove `tabs` if you do not read those fields, or use `activeTab` if you read them only after a click. Keep it when a wrapper hides the use from the scan.

### `MISSING_ICON_128` - warn

**Cause:** for a Chromium target, `manifest.icons` is set but has no `128` entry. The Chrome Web Store and Edge Add-ons require a 128 px icon. A manifest with no `icons` at all is not reported, because the auto-icons module or `action.default_icon` may supply them.

**Fix:** add a 128x128 PNG as `128` under `icons`, or let the auto-icons module generate the sizes.

### `SHRINK_PREVIEW` - info

**Cause:** you ran `extkit audit --shrink` without `--fix`. The message lists the permissions in `manifest.permissions` that no direct API call uses. Nothing was changed.

**Fix:** check that none is used through a wrapper library the scan cannot follow, then run `extkit audit --fix --shrink` to remove them from the config. The project's use of the `extkitjs/storage` wrapper is recognized, so `storage` is kept then. Only a static `manifest.permissions` array in `extkit.config` can be edited; with comments in the array, or a computed one, the audit reports `AUDIT_FIX_MANUAL` and you remove them by hand.

### `SHRINK_NOTHING` - info

**Cause:** you ran `extkit audit --shrink` and no declared permission looks unused.

**Fix:** none needed.

### `CONTENT_MATCH_HOST_PERMISSION` - info

**Cause:** an MV3 content-script match pattern is not covered by `host_permissions`, and the manifest has no `<all_urls>` / `*://*/*` wildcard. Content-script injection does not need a host permission; background or page fetches to that origin do.

**Fix:** add the origin to `host_permissions` only if the extension fetches it from the background or an extension page; otherwise ignore this hint.

### `PERMISSION_ESCALATION` - warn

**Cause:** an API permission is present in the current manifest but not in the previous one (`--prev`, or the last manifest saved by `publish`). New API permissions are visible to reviewers and users on update.

**Fix:** drop the permission if it is not needed, or ship it intentionally with release notes. `extkit publish` refuses to upload escalated permissions unless you pass `--allow-escalation`.

### `HOST_PERMISSION_ESCALATION` - error

**Cause:** a new `host_permissions` entry, or a new `content_scripts.matches` pattern, compared with the previous manifest. Chrome disables the extension on update until users re-accept.

**Fix:** request access at runtime with `optional_host_permissions` plus `permissions.request`, or accept the disable/re-review flow. `publish --allow-escalation` overrides the publish gate.

## Manifest & entrypoints

### `NO_ENTRYPOINTS` - error

**Cause:** `discoverEntrypoints()` found nothing under `entrypointsDir`.

**Fix:** add entry files such as `entrypoints/background.ts` or `entrypoints/popup/index.html`, or correct `srcDir`/`entrypointsDir` in the config.

### `MV3_WORLD_MAIN` - warn

**Cause:** an MV3 content script uses `world: "MAIN"`, so it runs in the page's JavaScript context where page scripts can inspect its globals and messages.

**Fix:** use the default ISOLATED world and pass data through `postMessage`. Use MAIN only for page APIs that require it, and keep no secrets or privileged calls there.

### `CSP_UNSAFE_EVAL` - error

**Cause:** the MV3 `content_security_policy.extension_pages` value contains `unsafe-eval` (after ignoring the allowed `wasm-unsafe-eval`).

**Fix:** remove `unsafe-eval`; use `wasm-unsafe-eval` for WebAssembly and eliminate eval-based code.

### `MV2_INVALID_ACTION` - error

**Cause:** an MV2 manifest uses `action`, which is MV3-only.

**Fix:** build MV3, or use `browser_action` on MV2. extkit generates the right key - check any custom manifest override.

### `MV2_INVALID_HOST_PERMISSIONS` - error

**Cause:** an MV2 manifest declares `host_permissions`, which MV2 does not support.

**Fix:** move the host patterns into `permissions` for MV2; MV3 keeps them in `host_permissions`.

### `INVALID_WAR_SHAPE` - error

**Cause:** MV2 `web_accessible_resources` contains non-string entries, or MV3 entries are not `{ resources, matches }` objects. The check inspects the first entry.

**Fix:** use the shape for the target manifest version, or remove the custom override and let extkit generate it.

### `INVALID_COMMAND_SHORTCUT` - error

**Cause:** `commands.*.suggested_key` is malformed: fewer than two parts, no primary modifier (`Ctrl`, `Command`, `MacCtrl`, `Alt`, `Search`), an unknown modifier, or an invalid key token. Valid tokens are `A`-`Z`, `0`-`9`, `F1`-`F12`, and named keys such as `Comma`, `Period`, `Home`, `End`, `PageUp`, `PageDown`, `Space`, `Insert`, `Delete`, `Up`, `Down`, `Left`, `Right`, and the `Media*` keys.

**Fix:** use a normal combination such as `Ctrl+Shift+Y` (modifiers: `Ctrl`, `Command`, `MacCtrl`, `Alt`, `Search`, `Shift`).

### `RESERVED_COMMAND_SHORTCUT` - warn

**Cause:** the shortcut is reserved by the browser (`Ctrl`/`Command` + `W`, `T`, `N`, `Q`) or combines `Ctrl` with `Alt`, which conflicts with keyboard layouts.

**Fix:** pick another combination.

### `COMMANDS_TOO_MANY_SHORTCUTS` - warn

**Cause:** more than four commands declare a `suggested_key`; Chrome only auto-assigns four.

**Fix:** give at most four commands shortcuts and let users assign the rest at `chrome://extensions/shortcuts`.

### `INVALID_EXTERNALLY_CONNECTABLE` - error

**Cause:** `externally_connectable` is not an object, or `matches` / `ids` are not arrays of strings.

**Fix:** use a shape like `{ "matches": ["https://example.com/*"], "ids": ["<extension-id>"] }` and remove invalid fields.

### `INVALID_OAUTH2` - error

**Cause:** `oauth2.client_id` is missing or empty, or `oauth2.scopes` is not an array of strings.

**Fix:** provide a non-empty `client_id` and string scopes, or remove the `oauth2` key.

### `MISSING_DEFAULT_LOCALE` - error

**Cause:** `default_locale` is set but `_locales/<locale>/messages.json` is missing from the build output, or manifest fields use `__MSG_*__` placeholders without a `default_locale`.

**Fix:** set `default_locale` and add `src/locales/<locale>.json`; extkit compiles it to `_locales/<locale>/messages.json`.

### `MISSING_DESCRIPTION` - error on Safari, warn elsewhere

**Cause:** the built manifest has no `description`, or it is empty. Safari refuses to load the extension ("Missing or empty `description` manifest entry"). Chrome and Firefox load it, but the stores use the description as the summary.

**Fix:** set `manifest.description` in `extkit.config.ts`, or `"description": "__MSG_extDescription__"` with a matching key in `_locales/<default>/messages.json`.

### `MISSING_MANIFEST_MSG_KEY` - error

**Cause:** a manifest field (`name`, `description`, `short_name`, `action.default_title`, `browser_action.default_title`, `page_action.default_title`) references `__MSG_key__`, but the key is missing from the default locale.

**Fix:** add the key to the default locale file, or remove the placeholder from the field.

## Locales & store listings

### `LOCALE_MISSING_KEY` - warn

**Cause:** a locale under `src/locales/*.json` is missing a key that exists in the reference locale (`en` when present, otherwise the alphabetically first locale).

**Fix:** add the key - copying the English value is fine while a translation is pending - or remove the key from the reference locale.

### `CWS_NAME_TOO_LONG` - warn

**Cause:** the resolved extension name exceeds the target's limit for that locale: Chrome and Opera 75, Edge 45, Firefox 45, Safari 30 characters. Where each number comes from is in `STORE_LIMITS` in `src/publish/listing.ts`: Chrome's is in its manifest reference, Edge's and Firefox's are on MDN's manifest `name` page (Microsoft and Mozilla's own pages state none; Firefox 136 accepts 75 locally, which AMO may follow), and Opera states no limit, so Chrome's is used.

**Fix:** shorten the name or the localized override. Despite the `CWS_` prefix, the code applies to every target's limits.

### `CWS_DESCRIPTION_TOO_LONG` - warn

**Cause:** the resolved description exceeds Chrome, Edge and Opera 132, Firefox 250, or Safari 4000 characters (the App Store description limit: Apple documents none for a Safari extension's manifest).

**Fix:** shorten the description or its localized override.

### `STORE_SUBTITLE_TOO_LONG` - warn

**Cause:** the subtitle in `store-listing/<locale>.md` exceeds Safari's 30-character limit.

**Fix:** shorten the subtitle in the listing metadata.

### `STORE_KEYWORDS_TOO_LONG` - warn

**Cause:** keywords in the store listing exceed Safari's limit of 100 **bytes** (Apple counts bytes, so accented and non-Latin letters take two or three).

**Fix:** trim the keyword list.

### `STORE_PROMO_TEXT_TOO_LONG` - warn

**Cause:** promotional text in the store listing exceeds Safari's 170-character limit.

**Fix:** trim the promotional text.

### `INVALID_SCREENSHOT_SIZE` - warn

**Cause:** a screenshot under `store-listing/<locale>/` is not an accepted size for the target - Chrome/Edge/Opera require 1280×800 or 640×400. The check needs a readable image and a locale messages file.

**Fix:** export the screenshot at one of the accepted dimensions.

## Browser targets

### `SAFARI_UNSUPPORTED_PERMISSION` - warn

**Cause:** the Safari build declares `sidePanel`, `declarativeNetRequestWithHostAccess`, `webRequestBlocking` or `identity`. Apple's compatibility guide lists `webRequestBlocking` and `identity` as unsupported.

**Fix:** remove or feature-gate the feature, use sibling APIs (`sidebar_action`, `declarativeNetRequest`, `webRequest` without blocking on macOS), start an OAuth flow in a new tab instead of `identity`, or ship it only on browsers that support it.

### `SAFARI_FILE_SCHEME_IGNORED` - warn

**Cause:** a `file:` pattern appears in `host_permissions`, `permissions` or a content script's `matches`. Safari ignores file URL schemes in manifest permissions.

**Fix:** remove the pattern from the Safari build; it has no effect.

### `SAFARI_UPDATE_URL` - warn

**Cause:** the manifest sets `update_url`, which Safari does not support.

**Fix:** drop it from the Safari build. Safari extensions update through the App Store.

### `SAFARI_EXTERNALLY_CONNECTABLE_IDS` - warn

**Cause:** `externally_connectable.ids` is set. Safari supports `externally_connectable` from 15.4, but not `ids`.

**Fix:** connect from web pages with `matches` only, or remove `ids` for the Safari build.

### `SAFARI_OFFSCREEN_MIN_VERSION` - warn

**Cause:** the Safari build declares `offscreen`. Safari added the offscreen API in version 27.3 (December 2026), so older Safari versions cannot run it.

**Fix:** feature-detect `chrome.offscreen` before using it and keep a fallback for older Safari, or tell users the extension needs Safari 27.3 or later.

### `SAFARI_GECKO_KEY` - warn

**Cause:** the Safari manifest contains Firefox's `browser_specific_settings.gecko` block.

**Fix:** scope that key to Firefox builds with a per-browser manifest override.

### `SAFARI_DYNAMIC_URL_WAR` - warn

**Cause:** a `web_accessible_resources` entry sets `use_dynamic_url: true`, which has limited support in Safari WebKit.

**Fix:** set it to `false` or omit it for the Safari build.

### `FIREFOX_UNSUPPORTED_PERMISSION` - warn

**Cause:** the Firefox build declares `offscreen` or `sidePanel`.

**Fix:** use `sidebar_action` for sidebars, feature-detect `offscreen` (not available on Firefox), or build a Chrome-only target for that feature.

### `FIREFOX_USERSCRIPTS_OPTIONAL` - warn

**Cause:** the Firefox build lists `userScripts` in `permissions`. In Firefox it is an optional-only permission (Chrome treats it as an install-time one).

**Fix:** move it to `optional_permissions` for the Firefox build and call `browser.permissions.request({ permissions: ["userScripts"] })` from a user gesture before `registerUserScript()` or `executeUserScript()`.

### `FIREFOX_DATA_COLLECTION` - warn

**Cause:** the Firefox build has no `browser_specific_settings.gecko.data_collection_permissions`. addons.mozilla.org has required this declaration from every new extension since 3 November 2025 and rejects the upload without it. Extensions that were already listed before that date are not affected.

**Fix:** set it in `manifest.browser_specific_settings.gecko` in `extkit.config`: `data_collection_permissions: { required: ["none"] }` if the extension collects no data, otherwise list the categories it collects. It needs Firefox 140 or later (Firefox for Android 142). extkit does not add it for you, because it is a statement about your extension's data use.

### `FIREFOX_MATCH_PATTERN_PORT` - warn

**Cause:** a content script `matches` entry, `host_permissions` entry or permission in the Firefox build includes a port, such as `http://localhost:3000/*`. Firefox does not support ports in match patterns (Firefox bugs 1362809 and 1468162), so the pattern silently never matches there. Chrome does match the port.

**Fix:** drop the port, for example `http://localhost/*`, which matches every port in Firefox. Keep the port in the Chrome build if you need to tell servers apart.

### `FIREFOX_FILE_ACCESS` - warn

**Cause:** the Firefox build matches `file://` URLs in `host_permissions`, `permissions` or a content script's `matches`. Since Firefox 153, access to local files is a separate permission ("Access local files on your computer") that is off by default for every extension, including ones already installed.

**Fix:** keep the patterns if you need them, but check `browser.extension.isAllowedFileSchemeAccess()` (it reports the real state from Firefox 153) and tell users to enable the permission in `about:addons` under "Permissions and data", for example from your options page via `runtime.openOptionsPage()`.

## Archives

### `MISSING_ARCHIVE_MANIFEST` - error

**Cause:** an archive audit (`publish`'s gate, or `extkit bundle`) found no `manifest.json` at the archive root - usually the zip wraps everything in a subdirectory.

**Fix:** archive the build output directory itself (`extkit pack` or `zipDirectory(outDir, path)`), not its parent.

### `INVALID_ARCHIVE_MANIFEST` - error

**Cause:** the archive's `manifest.json` could not be read or parsed as JSON.

**Fix:** rebuild and repack; make sure no build hook rewrites `manifest.json` into invalid JSON.

### `AUDIT_FIX_MANUAL` - info

**Cause:** `--fix` found missing permissions, but the config has no static `manifest.permissions: [...]` array to patch (dynamic config, or the key is absent).

**Fix:** add the permissions the report lists to `manifest.permissions` manually, then rerun `extkit audit`.

## Doctor checks

`extkit doctor` verifies the local toolchain and generated artifacts. It exits non-zero only when a check is `fail`.

### `bun-version` - fail

**Cause:** Bun is older than 1.5.0, which extkit requires.

**Fix:** run `bun upgrade`.

### `oxc-parser` - warn

**Cause:** the `oxc-parser` dependency cannot be imported; extkit falls back to regex metadata extraction.

**Fix:** run `bun install` in the project.

### `bun-image` - warn

**Cause:** `Bun.Image` is unavailable, so icons cannot be resized at build time.

**Fix:** upgrade Bun, or pre-generate `public/icons/*.png`.

### `browser-chrome` - warn

**Cause:** no Chrome, Chromium, Edge or Brave executable was found.

**Fix:** install one to use `extkit dev --open` and `extkit test --browser chrome`.

### `browser-firefox` - warn

**Cause:** no Firefox executable was found.

**Fix:** install Firefox to use `extkit test --browser firefox`.

### `android-adb` - warn

**Cause:** `adb` is not on `PATH`. Only needed for the `firefox-android` target.

**Fix:** add Android platform-tools to `PATH`, or ignore this check if you do not target Android.

### `project-config` - warn or fail

**Cause:** with `warn`, the config loaded but `entrypointsDir` does not exist. With `fail`, loading the config threw - syntax error, a missing dependency imported by `extkit.config.ts`/`wxt.config.ts`, or an invalid export.

**Fix:** run `extkit init` or correct `srcDir` for the warn case; fix the config syntax and `bun install` for the fail case.

### `prepared-types` - warn

**Cause:** `.extkit/types/imports.d.ts` has not been generated, so `#imports` types may be missing.

**Fix:** run `extkit prepare`. `extkit doctor --fix` does it for you.

### `gitignore` - warn

**Cause:** the project has a `.gitignore` (or is a git repository) that does not list `node_modules/`, `dist/` or `.extkit/`, so build output and generated files can end up in commits.

**Fix:** run `extkit doctor --fix`. It adds only the missing lines and keeps the rest of the file. It never creates a `.gitignore` outside a git repository.

### `permissions` - warn

**Cause:** the code calls extension APIs whose permission is not in `manifest.permissions`.

**Fix:** run `extkit doctor --fix` to add them, or add them yourself. Permissions already in `optional_permissions` do not count.

## `doctor --fix`

`extkit doctor --fix` repairs what is safe to repair and says what it changed (`fixed` in the output and in `--json`, with the names in the report's `fixed` list):

- `prepared-types`: runs `extkit prepare`.
- `gitignore`: appends the missing entries.
- `permissions`: adds the missing permissions to the config's `manifest.permissions`. A config it can't patch (a computed array) is reported, not changed.
- `oxc-parser`: runs `bun install` when the parser is missing and there is a `package.json`.

It never downloads browsers, installs Xcode or edits code. Run it twice and the second run changes nothing.

## See also

- [Build Checks](/guide/essentials/build-checks)
- [extkit audit](/cli/audit)
- [extkit doctor](/cli/doctor)
