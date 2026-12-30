# Inspect and verify a build

Commands that look at a build and print a report. They print JSON, and `loop`, `smoke` and `verify-determinism` exit with `1` when the check fails.

## `extkit loop`

```bash
extkit loop [dir] [--no-smoke] [--no-tests] [-b <browser>] [--json]
```

One pass of the whole check, for people and for AI agents: **build, audit, load in a real browser, run your tests**. It prints one report and exits with `1` if any step failed, so you run it again after each change until it passes.

```json
{ "ok": false, "browser": "chrome",
  "steps": [ { "name": "build", "status": "fail", "durationMs": 31, "note": "1 check failed" },
             { "name": "audit", "status": "skipped", "durationMs": 0, "note": "needs a finished build" },
             { "name": "smoke", "status": "skipped", "durationMs": 0, "note": "needs a finished build" },
             { "name": "test", "status": "pass", "durationMs": 840 } ],
  "issues": [ { "step": "build", "level": "error", "code": "MISSING_PERMISSION", "file": "entrypoints/background.ts",
                "message": "`chrome.cookies.getAll` needs the \"cookies\" permission ...",
                "fix": "Add \"cookies\" to manifest.permissions" } ],
  "next": "Add \"cookies\" to manifest.permissions" }
```

- Every problem is an entry in `issues` with a `step`, `level`, `code`, `message`, and where known a `file` and a one-line `fix`. `next` is the first fix to make. Warnings and info are listed but do not fail the loop.
- A build that stops on its own checks lists each check as an issue, not one summary line.
- In Firefox the popup and options pages open too. Firefox only allows that, and only says what an add-on's `moz-extension://` address is, for a browser started with system access, so extkit starts every Firefox it launches with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`.
- The browser step loads the build in a real browser and reports errors it collects. By default it runs only when a browser is installed; otherwise it is skipped, and the `note` says how to get one. `--smoke` requires it, `--no-smoke` skips it.
- The test step runs `bun test` in the project when it has test files (`--no-tests` skips it). A failing test is an issue named after the test. Tests that run longer than two minutes are stopped.
- When the output is not a terminal, or with `--json`, the report is JSON. In a terminal it is a short list.

The same call is available to AI tools as the MCP tool `extkit_loop`. It builds and audits only: the MCP server opens no browser and runs no tests. See [MCP server](/guide/essentials/mcp-server).

## `extkit inspect <entrypoint>`

```bash
extkit inspect popup
```

Shows how one entrypoint was resolved: its kind, source file, the files it emits and the part of the manifest it produced.

```json
{ "name": "popup", "kind": "popup", "format": "html",
  "emittedFiles": ["popup/index.html"],
  "manifestSection": { "default_popup": "popup/index.html" } }
```

## `extkit verify-determinism`

```bash
extkit verify-determinism [dir]
```

Builds twice and compares every output file. Prints `"deterministic": true` when they are the same and lists `onlyInBuild1`, `onlyInBuild2` and `changedFiles` when they are not. Use it before you rely on reproducible archives. See [Publishing](/guide/essentials/publishing).

## `extkit parity <expected> [actual]`

```bash
extkit parity .output/chrome-mv3 dist/chrome-mv3
```

Compares two build folders: permissions and host permissions added or removed, and whether the result is compatible. It is how you check a migration against the old tool's output. Content scripts are compared whatever their order. A file that only has another folder or hash (`popup.html` and `popup/index.html`, `assets/popup-AbC123.css` and `chunks/index-xyz789.css`) is listed as "Same files under another name or hash", not as missing. Only files with no counterpart show as "Only in expected" or "Only in actual". `--why` also lists the packages that make one build bigger than the other (`moment +58 KB`), read from the source maps of both builds, so build both with source maps first (`sourcemap: "linked"` in `extkit.config.ts`; `vite: () => ({ build: { sourcemap: true } })` in `wxt.config.ts`). The sizes are the bytes each package adds to the output scripts, taken from the source map mappings. Output that no mapping points at has its own row, `(not mapped to a source)`, and the report shows the total script size of both builds, so you can check that the rows account for the real gap. Two bundlers map their output differently, so a large unmapped row on one side means that side's map is less detailed, not that the package is bigger. "Biggest size differences" lists the files that account for most of the size gap (a file on both sides, a pair that moved, or one that exists on one side only), biggest first; `--json` has them as `sizeDiffs`.

## `extkit smoke`

```bash
extkit smoke [dir] [--kill-sw] [--url <page>] [--host-map host=addr:port] [--json]
```

Loads the built extension into a real browser and checks that:

- the background script starts (skipped when the build has no background),
- the popup, options and side panel pages open without errors or Content Security Policy violations (in Chromium, a `securitypolicyviolation` listener is injected before page scripts run, and console/exception CSP errors are captured too),
- the content scripts in the manifest cover a local test page and do not cover a second page that should be excluded. In Chrome it also checks that the script really ran: the page gets a JavaScript world that belongs to the extension. A script with `world: "MAIN"` leaves no such world, so only the manifest is read for it. If the test page never loads (a firewall that blocks the browser from this computer's local server, for example), the check falls back to the manifest and says nothing about the script. Firefox reads the manifest only. It applies only when a content script covers the test page (for example `<all_urls>`), and is skipped otherwise.

Pass `--kill-sw` to also run the **MV3 service worker sleep/wake torture test** (Chromium only): it terminates the active service worker target mid-session, triggers a wake via an extension page, and fails if the worker does not come back cleanly. In tests built on `launchTestExtension()`, `ext.killServiceWorker()` provides the same primitive.

To check one real page, pass `--url`:

```bash
extkit smoke --url https://shop.example/cart
extkit smoke --url http://shop.example/cart --host-map shop.example=127.0.0.1:4000
```

It opens the page in Chrome with the extension and checks that a content script runs there. It fails when no content script in the manifest matches the URL, when the page loads and none ran, or when the page does not load (a login, for example). `--host-map host=address:port` sends a host name to another address, so a copy of the page served on your computer can stand in for a site that needs a login. `--url` can be repeated. This shows that the script was injected on that page. It does not show that what it does (autofill, for example) is right, so test that by hand before a release.

It exits with `1` when a check fails, so it can gate CI. It needs Chrome (or Firefox with `--browser firefox`) installed.

## `extkit upgrade-rehearse <prev> <next>`

```bash
extkit upgrade-rehearse prev-1.0.0.zip dist/chrome-mv3 --strict
```

Installs the previous build (an unpacked directory, `.zip`, or `.xpi`) in a disposable browser profile, upgrades in-place to the candidate build, and verifies worker startup, extension ID retention, and the full manifest diff (`releaseDiff`, `addedWarnings`, `wouldDisableExtension`, `versionNotIncreased`). Pass `--strict` to fail when Chrome would disable the extension for existing users until they accept a new install warning.

## `extkit perf [dir]`

```bash
extkit perf dist/chrome-mv3 --baseline old/chrome-mv3 --runs 5
extkit perf dist/chrome-mv3 --tax
```

Starts the build in Chrome with a fresh profile, `--runs` times (default 5), and reports the median time for the background service worker to appear and for the popup (or options page) to finish loading. With `--baseline` it measures that build too and prints the change in milliseconds and percent. Chrome only. The numbers depend on the computer, so compare builds measured in the same session; a difference under about 10% is noise.

Pass `--tax` to run the **Tab Tax Advisor** instead (no browser required): it ranks every content script, background worker, and extension page by actual user cost — factoring in match breadth (`<all_urls>`, `*.host`, specific hosts), `run_at`, `all_frames`, and static import closures — with a `score`, `tier` (`critical`, `high`, `medium`, `low`), rough estimated parse time, and concrete advice on which static import to move behind `import()`.

## `extkit capabilities [target]`

```bash
extkit capabilities
```

Prints the extkit version, the Bun version, the browser adapters (id, engine and platforms) and the actions the CLI supports. It is for tools that need to know what the installed extkit can do.
