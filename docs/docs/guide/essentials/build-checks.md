# Build Checks

Every `extkit build` checks the extension it just built, for the browser it was built for. It reads your code and the generated manifest, and prints what a store or another browser would complain about, before you upload anything.

```text
[extkit] firefox-mv3: 1 finding
  warn FIREFOX_MATCH_PATTERN_PORT (manifest.json): Firefox does not support a port in match patterns, so http://localhost:3000/* will not match there ...
    rule: Firefox does not support a port in match patterns
    fix:  Drop the port: "http://localhost/*" matches any port.
```

Each finding has a **code**, the **rule** it comes from (a store policy or a browser limit) and a one-line **fix**. The codes are listed in [Finding codes](/guide/essentials/finding-codes). The same findings are on `BuildResult.findings`, so scripts and the MCP server can read them.

## A missing permission stops the build

An extension API call without its permission fails at runtime, and only when that code runs. So `extkit build` reads your code (with a syntax tree, not a text search) and stops when it finds one:

```text
[extkit] 1 check failed:
  MISSING_PERMISSION: `chrome.cookies.getAll` at entrypoints/background.ts:3 needs the "cookies" permission, which is not in manifest.permissions; it fails at runtime without it.
    fix: Add "cookies" to `manifest.permissions` in extkit.config (or to `optional_permissions` and request it with permissions.request()), or run `extkit audit --fix`.
```

What it follows: `chrome.x.y`, `browser.x.y`, `globalThis.chrome`, a copy such as `const api = browser`, destructuring such as `const { cookies } = chrome`, and `chrome["cookies"]`. A permission in `optional_permissions` counts as declared. It does not follow a name built at runtime (`chrome[name]`), so those never cause an error.

Two cases are only a warning (`MAYBE_MISSING_PERMISSION`): `tabs.query`, `tabs.get`, `tabs.getCurrent` and `tabs.onUpdated` work without `tabs`, but the tab's `url` and `title` are hidden. On Firefox and Safari, Chrome-only APIs such as `sidePanel` are not demanded, because that code is usually guarded.

In `extkit dev` the error is printed and the dev server keeps running. To build anyway, or to choose which codes stop the build:

```ts
checks: { failOn: [] }                       // never stop for a finding
checks: { failOn: ["MISSING_PERMISSION", "REMOTE_SCRIPT_URL"] }
```

## Every target

A build for several targets checks each one on its own. `extkit build --targets chrome-mv3,firefox-mv3` can print a finding for Firefox that Chrome does not have.

## In `extkit dev`

A finding is printed once. A rebuild prints only what is new, so the terminal stays readable. Findings are still in each `BuildResult`.

The checks run after the reload is sent, not before it, so a save is not slowed by them (about 10 ms on a small project). Their findings appear a moment after the save summary. From the API, `buildExtension(root, { devReloadPort, deferChecks: true })` returns without `findings` and with a `checksDone` promise that settles with them.

## Configure it

```ts
// extkit.config.ts
export default defineConfig({
  checks: {
    level: "warn",              // "warn" (default), "error" or "off"
    ignore: ["UNUSED_PERMISSION"], // codes to leave out
    failOn: ["MISSING_PERMISSION"], // codes that stop a build (this is the default)
    showInfo: false,            // true also shows info-level findings
  },
});
```

- `level: "error"` fails the build when an **error**-level finding is left. Use it in CI. Warnings fail the build only if their code is in `failOn`.
- `failOn` lists codes that stop the build at any level. The default is `["MISSING_PERMISSION"]`.
- `level: "off"` skips the checks, including `failOn`.
- `ignore` takes finding codes. Ignore a code only when you have decided it does not apply.
- `suppressWarnings: true` keeps warn-level findings out of the terminal. They stay on the result.

## Cost

The checks add a few milliseconds to a build (3 to 20 ms on the example projects). `BuildResult.stageTimings.checksMs` shows the exact time.

## What this is not

The checks read code with patterns, so a permission used only through a wrapper library can look unused, which is why `UNUSED_PERMISSION` is an info finding and hidden by default. They do not replace `extkit audit --prev`, which compares with your last published manifest.

## What this update changes for users

If the project has a last published manifest (`.extkit/last-published-manifest.json`, saved by `extkit publish`), every build compares with it, and `extkit audit --prev <manifest.json>` does the same for any file. It reports permissions and hosts added or removed, and the install warnings users will see because of it:

```text
Compared with the published 1.0.0 (this build is 1.1.0):
  Permissions removed: storage
  Hosts added: https://b.example.com/*
  Users will see new warnings, and Chrome turns the extension off for them until they accept:
    + Read and change your data on b.example.com
```

A new warning raises `NEW_INSTALL_WARNING`. To avoid it, move the permission or host to `optional_permissions` or `optional_host_permissions`, or narrow it. `VERSION_NOT_INCREASED` means the store would refuse the upload. The warning names are Chrome's own wording and cover the common permissions; a permission it does not know is listed as "May show a warning". The report is also in `releaseDiff` of the audit's JSON output.

## Size advice

A content script is downloaded and parsed on every page that matches it, so its size is paid on each page load. Every build looks at what went into each content script:

```text
warn LARGE_CONTENT_SCRIPT content-scripts/content.js is 305 KB, over the 100 KB limit. It is injected on every page the user opens. The browser downloads and parses it for each one. Largest parts: react-dom (130 KB), moment (60 KB).
info HEAVY_DEPENDENCY moment adds 60 KB to content-scripts/content.js. A lighter option: dayjs or date-fns, or Intl.DateTimeFormat.
warn DUPLICATE_DEPENDENCY dup is bundled 2 times into content-scripts/content.js (node_modules/dup, node_modules/a/node_modules/dup); the extra copies add 18 KB.
```

- `LARGE_CONTENT_SCRIPT` says how many sites run the script (every page, or the first few match patterns) and which packages are the biggest part. Fix it by loading the heavy part with `import()` when the page needs it, or by doing the work in the background and messaging it. Change the limit with `checks.contentScriptKb` (default 100).
- `HEAVY_DEPENDENCY` names a lighter option for a few well-known packages (moment, lodash, jquery, axios, rxjs, core-js) once they add 10 KB or more. It is shown with `showInfo: true`.
- `DUPLICATE_DEPENDENCY` means one package was bundled from two install paths into the same file. Make the versions agree or add an `overrides` entry.

- `LARGE_BACKGROUND`: the background script is over `checks.backgroundKb` (default 300). A service worker is parsed again every time the browser wakes it, so its size is paid on each wake.
- `LARGE_PAGE`: an extension page (popup, options, side panel...) loads more than `checks.pageKb` (default 500) of JavaScript. The count includes the shared chunks the page imports, once each, and leaves out code behind a dynamic `import()`, which the page does not wait for.

`HEAVY_DEPENDENCY` and `DUPLICATE_DEPENDENCY` are also reported for the background and for each page. A measurement is skipped when its pass did not run in this build (a cached pass in `extkit dev`). Silence a code with `checks.ignore`.

## Hosts your code fetches

`extkit audit` (and a build with `checks.showInfo: true`) reports `HOST_PERMISSION_SUGGESTED` when the background or an extension page calls `fetch("https://api.example.com/...")` and no host permission covers that site. A page like that is subject to the site's CORS rules; the permission lifts them. It is an `info` hint, because plenty of APIs allow cross-origin requests already. It reads literal addresses only (a string, or a template that starts with the full host), once per site, and skips content scripts and `localhost`.

## See also

- [Finding Codes](/guide/essentials/finding-codes)
- [Manifest & Permissions](/guide/essentials/manifest-and-permissions)
- [extkit audit](/cli/audit)
- [Publishing](/guide/essentials/publishing)
