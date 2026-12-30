# Dev Server & Live Reload

How `extkit dev` rebuilds and reloads while you edit, and how it picks the browser it opens. The flags are on the [`extkit dev`](/cli/dev) page.

## Live Dev Mode (`extkit dev`)

```bash
bunx extkitjs dev --browser chrome --port 3000 --open
```

- Watches `rootDir` (including `entrypoints/`, `extkit.config.ts`, `public/`), rebuilds incrementally, and serves UI pages (or an HTML build-error overlay / `404` diagnostic on missing paths).
- Injects a lightweight WebSocket client (`extkit-reload.js`) on `ws://127.0.0.1:<port>/__extkit_reload` to auto-reload the extension on change.
- Launches Chrome or Firefox directly with the unpacked extension loaded when `--open` is passed (`findBrowserExecutable()`, `launchExtensionBrowser()`, and `WebDriverBiDiClient`).

### What reloads when you save

`extkit dev` picks the smallest update that is safe. Classification is by file path (`classifyDevChange`), and **anything it cannot attribute to a single entrypoint reloads the whole extension**, so a stale background script is never left behind.

| You change | What happens | Page state |
| :--- | :--- | :--- |
| `entrypoints/*.content.*`, `entrypoints/content.*`, `entrypoints/content/**` (including its CSS) | Only the matching content script is cleaned up (`__extkit_cs_cleanup`) and re-injected into open matching tabs through `chrome.scripting`; the tab is not reloaded | Page keeps running; your script's `onInvalidated` handlers run |
| `entrypoints/popup/**`, `options`, `sidepanel`, `newtab`, `devtools`, `sandbox`, `offscreen` (code or HTML) | Module re-import when the page registers hot acceptors, otherwise a page reload that restores form fields and scroll position | Form values and scroll restored; in-memory state is not |
| Stylesheets under those entrypoints, or any other `.css` | Stylesheets are swapped in place with no reload | Fully preserved |
| `entrypoints/background*` | Full extension reload (`chrome.runtime.reload()`) | Service worker restarts |
| Shared code (`src/**`, utilities), `extkit.config.*`, `public/**`, manifest inputs | Full extension reload | Everything restarts |
| Several files at once (a git checkout, a formatter run) | Full extension reload | Everything restarts |

Notes:

**Shared code is followed through its imports.** From the second save on, `extkit dev` knows which parts of the build (background, pages, each content script) import the file you changed, because a part is rebuilt only when one of its files changed. So a module only the popup imports reloads the pages and leaves the extension running, and a module only a content script imports refreshes just that script, even though both live under `src/`. A changed manifest, or a rebuilt background, still reloads the whole extension. The save summary says why: `pages reload: only extension pages rebuilt; background and content scripts are untouched`.

The first save after `extkit dev` starts has nothing earlier to compare with, so it uses the file-path table above. So does a save that rebuilds pages and content scripts together, or one that rebuilds nothing it can name; those reload more, never less.

- Targeted content-script updates need `chrome.scripting` (Chromium). Where it is unavailable (for example Firefox MV2) the extension reloads instead.
- A change under a directory that merely *looks* like an entrypoint (`src/shared/content/`, `src/utils/options.ts`) is shared code and reloads everything.
- If you set a custom `entrypointsDir` outside a folder named `entrypoints/`, UI pages fall back to a full reload; content scripts keep their fast path through the `*.content.*` naming convention.
- The matrix above is enforced by `test/dev-classify.test.ts`.

### Support by browser

The table above is what the dev server decides. What the browser can then do depends on the browser. "Tested" says how each cell is checked today.

| | Chrome, Edge, Opera (MV3) | Firefox (MV3) | Firefox (MV2) | Safari |
| :--- | :--- | :--- | :--- | :--- |
| Content script re-injected without a tab reload | Yes, through `chrome.scripting` | Yes where `chrome.scripting` exists (Firefox 102+) | No: the extension reloads | Not checked |
| Popup, options, side panel: module re-import or state-restoring reload | Yes | Yes | Yes | Not checked |
| Stylesheet swap without reload | Yes | Yes | Yes | Not checked |
| Background change | `chrome.runtime.reload()` | `chrome.runtime.reload()` (Firefox accepts the `chrome` namespace) | `chrome.runtime.reload()` | Not checked |
| Several files at once | Full reload | Full reload | Full reload | Not checked |
| Tested | Unit tests with a mocked `chrome`; real Chrome loads the dev build and applies a content script update in the e2e test | Unit tests only | Unit tests only | Build only (Xcode in CI); live reload not tried |

What "unit tests" means here: `test/dev-classify.test.ts` checks which update each file gets, `test/content-hmr.test.ts` checks the messages the dev server sends and what the injected background client does with them (including the fallback to a reload when `chrome.scripting` is missing), and `test/dev-server.test.ts` covers the server itself.

**Verified in a real browser (Chrome only):** `test/e2e/dev-reload.e2e.test.ts` starts the dev server, loads the dev build into headless Chrome, opens a page, edits a content script twice and waits for the tab to run the new code each time. Run it with `bun run test:e2e:dev`. Writing it found two bugs that the unit tests could not see, both fixed: Chrome refused to load a dev build at all because of the file `__extkit_reload.js` in its root (Chrome reserves names starting with `_`; the file is now `extkit-reload.js`), and a content script update did nothing unless the project also had host permissions, because the worker could not find the tab (a dev build now adds the content script sites as host permissions).

**Not verified in a browser:** a background change (`chrome.runtime.reload()`): an extension loaded over the debugging protocol is not brought back after a reload, so that test cannot see the worker restart. Page reloads, stylesheet swaps and everything on Firefox, Edge and Safari are unit-tested only. The 1.0 criterion stays open for those.

## Choosing which browser binary runs

`extkit dev --open`, `extkit start` and `extkit test` use the Chrome or Firefox they find on your machine. To use a specific one (Chrome for Testing, Chromium, a Firefox Developer Edition build, a CI-provided binary), point at it:

```bash
extkit dev --open --chromium-binary "/path/to/chrome"
extkit dev --open --browser firefox --gecko-binary "/path/to/firefox"
extkit test --chromium-binary "/path/to/chrome"
```

`--chromium-binary` applies to `chrome`, `edge` and `opera`; `--gecko-binary` applies to `firefox`. The first source that is set wins:

| Order | Source |
| --- | --- |
| 1 | `--chromium-binary` / `--gecko-binary` (`extkit test` also passes it to your tests as `EXTKIT_CHROMIUM_BINARY` / `EXTKIT_GECKO_BINARY`) |
| 2 | `webExt.binaries.<browser>` in `extkit.config.ts` (relative paths are relative to the project) |
| 3 | `CHROME_FOR_TESTING_PATH`, `CHROMIUM_BINARY`, `CHROME_BINARY` (Edge also reads `EDGE_BINARY`), or `FIREFOX_BINARY` |
| 4 | A browser installed with `extkit install-browser chrome` / `extkit install-browser firefox` (the newest one) |
| 5 | A browser found in the usual install locations |

If a path from 1-3 does not exist, extkit stops and tells you which setting it came from. It does not quietly launch a different browser. `extkit doctor` reports the same result.

## Letting an AI agent look at the running extension (Chrome DevTools MCP)

`extkit dev --open` starts Chrome with a debugging port, and Google's [Chrome DevTools MCP server](https://developer.chrome.com/blog/chrome-devtools-mcp) can attach to a Chrome that is already running. The agent then edits code, `extkit dev` rebuilds and reloads, and the agent looks at the result in the same browser. The port is chosen by Chrome and written to `.extkit/profile-chrome/DevToolsActivePort` (first line). With Claude Code:

```bash
claude mcp add chrome-devtools -- npx chrome-devtools-mcp@latest \
  --browserUrl http://127.0.0.1:$(head -1 .extkit/profile-chrome/DevToolsActivePort) \
  --categoryExtensions --experimentalIncludeAllPages --no-usage-statistics
```

(Run it after `extkit dev --open` has started Chrome; the port changes on each start, so add the server again, or start `extkit dev` with a profile you keep and look the port up in a small wrapper script.) `--categoryExtensions` adds the extension tools, and `--no-usage-statistics` turns off the usage statistics the server sends to Google by default.

We tried it with chrome-devtools-mcp 1.17.0 and Chrome for Testing 159, on a project with a popup, a background script and a content script. From the agent's side:

- `list_extensions` shows the extension from `extkit dev`, and `list_pages` lists its popup under "Extension Pages" and its background under "Extension Service Workers" (`sw-1: chrome-extension://…/background.js`).
- `take_snapshot`, `click` and `fill` work on the popup page; `evaluate_script` runs in the popup (`chrome.storage.local.get()` returned what the background had stored), in a normal page the content script matches (it read the `data-` attribute the content script set), and in the service worker (`evaluate_script` with `serviceWorkerId`).
- Tools take a `pageId` (or a `serviceWorkerId`) that `list_pages` gives; a call without one is refused.

Limits we saw: console messages from before the server attached are not kept, `list_console_messages` wants a `pageId` (so the service worker's console is not available through it), and the server's `reload_extension`, `install_extension` and `uninstall_extension` tools were not tried (`extkit dev` already reloads the extension on every save, and a second tool doing it could race).

### Firefox: Mozilla's server

[`@mozilla/firefox-mcp`](https://firefox-source-docs.mozilla.org/ai-agent-tools/firefox-devtools-mcp.html) attaches to a running Firefox with `--connect-existing`, over Marionette (port 2828), which is not on in the Firefox that `extkit dev` starts. Turn it on with an environment variable, which that Firefox inherits:

```bash
MOZ_MARIONETTE=1 extkit dev --open -b firefox
claude mcp add firefox -- npx @mozilla/firefox-mcp@latest --connect-existing --marionette-port 2828 --tool-preset developer
```

We tried version 0.11.2 with Firefox on macOS. `list_extensions` shows the add-on with its id, its `moz-extension://` **UUID**, its base URL and its background scripts. `new_page` with `moz-extension://<uuid>/popup/index.html` opens the popup; `take_snapshot`, `click_by_uid` and `fill_by_uid` work on it; and `evaluate_script` ran in the popup (`browser.storage.local.get()` returned what the background had stored) and on a page the content script matches. It needs the `developer` preset or higher for `evaluate_script`. Firefox accepts one Marionette client at a time, so a second agent has to wait. It has `install_extension` too, with the same caution as above. The server can also start a Firefox of its own, and then `install_extension` takes the folder from `extkit build -b firefox`; `extkit dev`'s reload does not reach that Firefox.

### Safari

Safari 27 has an MCP server built into `safaridriver` (`/usr/bin/safaridriver --mcp`, the [Safari MCP server](https://developer.apple.com/documentation/safari-developer-tools/connecting-an-ai-agent-to-safari.md)). It started on Safari 27.3 and answered (server "Safari" 1.0.0), `list_tabs` and `create_tab` worked, and it has 17 tools, all about the page: tabs, `evaluate_javascript`, `page_interactions`, `get_page_content`, network requests, console messages and screenshots. **It has no tool for extensions**, and we did not run a Safari web extension under it: that needs the Xcode project from `extkit safari` and the extension switched on in Safari, which a test cannot do. Use it to look at the pages your extension changes, not to inspect the extension.

## Where the rest went

- Download a browser: [`extkit install-browser`](/cli/install)
- Write and run tests: [Testing](/guide/essentials/testing) and [`extkit test`](/cli/verify)
- Check a build before upload: [`extkit audit`](/cli/audit) and [Build Checks](/guide/essentials/build-checks)
- Build, zip and upload: [`extkit pack`](/cli/pack) and [Publishing](/guide/essentials/publishing)

## See also

- [extkit dev](/cli/dev)
- [Control Bridge & Live Commands](/guide/essentials/control-bridge)
- [Build Checks](/guide/essentials/build-checks)
