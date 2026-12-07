# Audit & Doctor Finding Codes

Reference for every code `extkit audit` can emit and every check `extkit doctor` reports, with what causes it and how to clear it.

```bash
bunx extkitjs audit --json          # findings: [{ level, code, message, file? }]
bunx extkitjs doctor --json         # checks:   [{ name, status, message, fix? }]
```

- **`error`** fails `extkit audit` and blocks both `extkit pack` and `extkit publish`.
- **`warn`** fails only with `audit --strict`; unresolved permission escalation also blocks pack and publish.
- **`info`** never fails.
- Doctor checks are `pass`, `warn` or `fail`; only `fail` makes `extkit doctor` exit non-zero.

`src/audit.ts` currently emits **36** distinct codes. **15** of them can block `pack` or `publish`; the other 21 are advisory and never stop a release.

The audit reads the built `manifest.json` when one exists (otherwise the config manifest), scans source files for API use, and validates the manifest schema. API detection strips comments and string literals, but the `eval` and remote-URL checks run on the raw file text — a mention inside a comment or string can still trigger them. Wrapper code the scanner cannot see through (for example `const { tabs } = browser` re-exported from another module) is reported conservatively.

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
| `MV2_INVALID_ACTION` | error | pack + publish |
| `MV2_INVALID_HOST_PERMISSIONS` | error | pack + publish |
| `INVALID_WAR_SHAPE` | error | pack + publish |
| `INVALID_COMMAND_SHORTCUT` | error | pack + publish |
| `INVALID_EXTERNALLY_CONNECTABLE` | error | pack + publish |
| `INVALID_OAUTH2` | error | pack + publish |
| `MISSING_ARCHIVE_MANIFEST` | error | publish (archive audit) |
| `INVALID_ARCHIVE_MANIFEST` | error | publish (archive audit) |
| `PERMISSION_ESCALATION` | warn | pack + publish when the previous manifest shows the new permission |

- `--allow-escalation` is the only override. It removes `PERMISSION_ESCALATION` and `HOST_PERMISSION_ESCALATION` from the blocking set and skips the `escalatedPermissions` check.
- `--strict` only affects `extkit audit`. Other warnings — store character limits, screenshot sizes, target compatibility, locale parity, unused permissions — never block pack or publish.
- `info` findings never block anything.

## Source scan

### `ANDROID_UNSUPPORTED_API` — warn

**Cause:** the target is `firefox-android` and the source references `sidePanel`, `sidebarAction`, `windows`, `commands`, `devtools` or `omnibox`, which Firefox for Android does not implement.

**Fix:** feature-detect before calling, move sidebar UI to `sidebar_action`, or build a desktop target (`--browser firefox`).

### `MV3_EVAL_BLOCKED` — error

**Cause:** the file contains `eval(` or `new Function(`. MV3's content security policy forbids dynamic code in extension pages and the service worker.

**Fix:** replace dynamic evaluation with static code (`JSON.parse`, lookup tables, function maps). If it is genuinely required, isolate it in a `sandbox` entrypoint, which cannot use extension APIs.

### `REMOTE_SCRIPT_URL` — warn

**Cause:** the raw source contains an `http(s)://…js` URL. Chrome Web Store rejects extensions that load remotely hosted executable code.

**Fix:** bundle the script into the extension and fetch only data (JSON, images) from remote origins.

### `SW_NON_TOPLEVEL_LISTENER` — warn

**Cause:** an MV3 background file registers a `browser.*` / `chrome.*` event listener inside a `setTimeout`/`setInterval` callback, or after an `await` inside an async function. Chrome can terminate the worker before registration runs, so the event is missed.

**Fix:** register listeners synchronously at module top level and do async work inside the listener. The check is heuristic; confirm each flagged site.

## Permissions

### `MISSING_PERMISSION` — warn

**Cause:** source uses `chrome.<api>` / `browser.<api>` (including `chrome["api"]` and `const { api } = chrome`) but the built manifest's `permissions` does not include it.

**Fix:** add the permission under `manifest.permissions` in the config, or run `extkit audit --fix` when the config contains a static permissions array. Usage hidden behind a wrapper will not be detected.

### `UNUSED_PERMISSION` — info

**Cause:** a permission is declared but no direct API call was found.

**Fix:** remove it to keep the manifest least-privileged, or keep it when access happens through a wrapper or imported library the scan cannot follow.

### `CONTENT_MATCH_HOST_PERMISSION` — info

**Cause:** an MV3 content-script match pattern is not covered by `host_permissions`, and the manifest has no `<all_urls>` / `*://*/*` wildcard. Content-script injection does not need a host permission; background or page fetches to that origin do.

**Fix:** add the origin to `host_permissions` only if the extension fetches it from the background or an extension page; otherwise ignore this hint.

### `PERMISSION_ESCALATION` — warn

**Cause:** an API permission is present in the current manifest but not in the previous one (`--prev`, or the last manifest saved by `publish`). New API permissions are visible to reviewers and users on update.

**Fix:** drop the permission if it is not needed, or ship it intentionally with release notes. `extkit publish` refuses to upload escalated permissions unless you pass `--allow-escalation`.

### `HOST_PERMISSION_ESCALATION` — error

**Cause:** a new `host_permissions` entry, or a new `content_scripts.matches` pattern, compared with the previous manifest. Chrome disables the extension on update until users re-accept.

**Fix:** request access at runtime with `optional_host_permissions` plus `permissions.request`, or accept the disable/re-review flow. `publish --allow-escalation` overrides the publish gate.

## Manifest & entrypoints

### `NO_ENTRYPOINTS` — error

**Cause:** `discoverEntrypoints()` found nothing under `entrypointsDir`.

**Fix:** add entry files such as `entrypoints/background.ts` or `entrypoints/popup/index.html`, or correct `srcDir`/`entrypointsDir` in the config.

### `MV3_WORLD_MAIN` — warn

**Cause:** an MV3 content script uses `world: "MAIN"`, so it runs in the page's JavaScript context where page scripts can inspect its globals and messages.

**Fix:** use the default ISOLATED world and pass data through `postMessage`. Use MAIN only for page APIs that require it, and keep no secrets or privileged calls there.

### `CSP_UNSAFE_EVAL` — error

**Cause:** the MV3 `content_security_policy.extension_pages` value contains `unsafe-eval` (after ignoring the allowed `wasm-unsafe-eval`).

**Fix:** remove `unsafe-eval`; use `wasm-unsafe-eval` for WebAssembly and eliminate eval-based code.

### `MV2_INVALID_ACTION` — error

**Cause:** an MV2 manifest uses `action`, which is MV3-only.

**Fix:** build MV3, or use `browser_action` on MV2. extkit generates the right key — check any custom manifest override.

### `MV2_INVALID_HOST_PERMISSIONS` — error

**Cause:** an MV2 manifest declares `host_permissions`, which MV2 does not support.

**Fix:** move the host patterns into `permissions` for MV2; MV3 keeps them in `host_permissions`.

### `INVALID_WAR_SHAPE` — error

**Cause:** MV2 `web_accessible_resources` contains non-string entries, or MV3 entries are not `{ resources, matches }` objects. The check inspects the first entry.

**Fix:** use the shape for the target manifest version, or remove the custom override and let extkit generate it.

### `INVALID_COMMAND_SHORTCUT` — error

**Cause:** `commands.*.suggested_key` is malformed: fewer than two parts, no primary modifier (`Ctrl`, `Command`, `MacCtrl`, `Alt`, `Search`), an unknown modifier, or an invalid key token. Valid tokens are `A`–`Z`, `0`–`9`, `F1`–`F12`, and named keys such as `Comma`, `Period`, `Home`, `End`, `PageUp`, `PageDown`, `Space`, `Insert`, `Delete`, `Up`, `Down`, `Left`, `Right`, and the `Media*` keys.

**Fix:** use a normal combination such as `Ctrl+Shift+Y` (modifiers: `Ctrl`, `Command`, `MacCtrl`, `Alt`, `Search`, `Shift`).

### `RESERVED_COMMAND_SHORTCUT` — warn

**Cause:** the shortcut is reserved by the browser (`Ctrl`/`Command` + `W`, `T`, `N`, `Q`) or combines `Ctrl` with `Alt`, which conflicts with keyboard layouts.

**Fix:** pick another combination.

### `COMMANDS_TOO_MANY_SHORTCUTS` — warn

**Cause:** more than four commands declare a `suggested_key`; Chrome only auto-assigns four.

**Fix:** give at most four commands shortcuts and let users assign the rest at `chrome://extensions/shortcuts`.

### `INVALID_EXTERNALLY_CONNECTABLE` — error

**Cause:** `externally_connectable` is not an object, or `matches` / `ids` are not arrays of strings.

**Fix:** use a shape like `{ "matches": ["https://example.com/*"], "ids": ["<extension-id>"] }` and remove invalid fields.

### `INVALID_OAUTH2` — error

**Cause:** `oauth2.client_id` is missing or empty, or `oauth2.scopes` is not an array of strings.

**Fix:** provide a non-empty `client_id` and string scopes, or remove the `oauth2` key.

### `MISSING_DEFAULT_LOCALE` — error

**Cause:** `default_locale` is set but `_locales/<locale>/messages.json` is missing from the build output, or manifest fields use `__MSG_*__` placeholders without a `default_locale`.

**Fix:** set `default_locale` and add `src/locales/<locale>.json`; extkit compiles it to `_locales/<locale>/messages.json`.

### `MISSING_MANIFEST_MSG_KEY` — error

**Cause:** a manifest field (`name`, `description`, `short_name`, `action.default_title`, `browser_action.default_title`, `page_action.default_title`) references `__MSG_key__`, but the key is missing from the default locale.

**Fix:** add the key to the default locale file, or remove the placeholder from the field.

## Locales & store listings

### `LOCALE_MISSING_KEY` — warn

**Cause:** a locale under `src/locales/*.json` is missing a key that exists in the reference locale (`en` when present, otherwise the alphabetically first locale).

**Fix:** add the key — copying the English value is fine while a translation is pending — or remove the key from the reference locale.

### `CWS_NAME_TOO_LONG` — warn

**Cause:** the resolved extension name exceeds the target's limit for that locale: Chrome/Edge/Opera 45, Firefox 50, Safari 30 characters.

**Fix:** shorten the name or the localized override. Despite the `CWS_` prefix, the code applies to every target's limits.

### `CWS_DESCRIPTION_TOO_LONG` — warn

**Cause:** the resolved description exceeds Chrome/Edge/Opera 132, Firefox 250, or Safari 170 characters.

**Fix:** shorten the description or its localized override.

### `STORE_SUBTITLE_TOO_LONG` — warn

**Cause:** the subtitle in `store-listing/<locale>.md` exceeds Safari's 30-character limit.

**Fix:** shorten the subtitle in the listing metadata.

### `STORE_KEYWORDS_TOO_LONG` — warn

**Cause:** keywords in the store listing exceed Safari's 100-character limit.

**Fix:** trim the keyword list.

### `STORE_PROMO_TEXT_TOO_LONG` — warn

**Cause:** promotional text in the store listing exceeds Safari's 170-character limit.

**Fix:** trim the promotional text.

### `INVALID_SCREENSHOT_SIZE` — warn

**Cause:** a screenshot under `store-listing/<locale>/` is not an accepted size for the target — Chrome/Edge/Opera require 1280×800 or 640×400. The check needs a readable image and a locale messages file.

**Fix:** export the screenshot at one of the accepted dimensions.

## Browser targets

### `SAFARI_UNSUPPORTED_PERMISSION` — warn

**Cause:** the Safari build declares `offscreen`, `sidePanel` or `declarativeNetRequestWithHostAccess`.

**Fix:** remove or feature-gate the feature, use sibling APIs (`sidebar_action`, `declarativeNetRequest`), or ship it only on browsers that support it.

### `SAFARI_GECKO_KEY` — warn

**Cause:** the Safari manifest contains Firefox's `browser_specific_settings.gecko` block.

**Fix:** scope that key to Firefox builds with a per-browser manifest override.

### `SAFARI_DYNAMIC_URL_WAR` — warn

**Cause:** a `web_accessible_resources` entry sets `use_dynamic_url: true`, which has limited support in Safari WebKit.

**Fix:** set it to `false` or omit it for the Safari build.

### `FIREFOX_UNSUPPORTED_PERMISSION` — warn

**Cause:** the Firefox build declares `offscreen` or `sidePanel`.

**Fix:** use `sidebar_action` for sidebars, feature-detect `offscreen` (not available on Firefox), or build a Chrome-only target for that feature.

## Archives

### `MISSING_ARCHIVE_MANIFEST` — error

**Cause:** an archive audit (`publish`'s gate, or `extkit bundle`) found no `manifest.json` at the archive root — usually the zip wraps everything in a subdirectory.

**Fix:** archive the build output directory itself (`extkit pack` or `zipDirectory(outDir, path)`), not its parent.

### `INVALID_ARCHIVE_MANIFEST` — error

**Cause:** the archive's `manifest.json` could not be read or parsed as JSON.

**Fix:** rebuild and repack; make sure no build hook rewrites `manifest.json` into invalid JSON.

### `AUDIT_FIX_MANUAL` — info

**Cause:** `--fix` found missing permissions, but the config has no static `manifest.permissions: [...]` array to patch (dynamic config, or the key is absent).

**Fix:** add the permissions the report lists to `manifest.permissions` manually, then rerun `extkit audit`.

## Doctor checks

`extkit doctor` verifies the local toolchain and generated artifacts. It exits non-zero only when a check is `fail`.

### `bun-version` — fail

**Cause:** Bun is older than 1.4.0, which extkit requires.

**Fix:** run `bun upgrade`.

### `oxc-parser` — warn

**Cause:** the `oxc-parser` dependency cannot be imported; extkit falls back to regex metadata extraction.

**Fix:** run `bun install` in the project.

### `bun-image` — warn

**Cause:** `Bun.Image` is unavailable, so icons cannot be resized at build time.

**Fix:** upgrade Bun, or pre-generate `public/icons/*.png`.

### `browser-chrome` — warn

**Cause:** no Chrome, Chromium, Edge or Brave executable was found.

**Fix:** install one to use `extkit dev --open` and `extkit test --browser chrome`.

### `browser-firefox` — warn

**Cause:** no Firefox executable was found.

**Fix:** install Firefox to use `extkit test --browser firefox`.

### `android-adb` — warn

**Cause:** `adb` is not on `PATH`. Only needed for the `firefox-android` target.

**Fix:** add Android platform-tools to `PATH`, or ignore this check if you do not target Android.

### `project-config` — warn or fail

**Cause:** with `warn`, the config loaded but `entrypointsDir` does not exist. With `fail`, loading the config threw — syntax error, a missing dependency imported by `bunext.config.ts`/`wxt.config.ts`, or an invalid export.

**Fix:** run `extkit init` or correct `srcDir` for the warn case; fix the config syntax and `bun install` for the fail case.

### `prepared-types` — warn

**Cause:** `.bunext/types/imports.d.ts` has not been generated, so `#imports` types may be missing.

**Fix:** run `extkit prepare`.
