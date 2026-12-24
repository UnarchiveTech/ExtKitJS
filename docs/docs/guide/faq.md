---
description: "Answers to common ExtKitJS questions about browsers, content scripts, permissions, builds and publishing."
---

# FAQ

Short answers to questions that come up often. Each links to the page with the details.

## Development

### Why does `extkit dev` open no browser?

It opens one only when you ask: `extkit dev --open` (add `--browser firefox` for Firefox). Without `--open` it builds, watches and serves the reload socket, and you load the `.extension/<browser>-mv<n>` folder yourself. See [Dev Server & Live Reload](/guide/essentials/dev-and-testing).

### How do I stay logged in to a website between runs?

With `--open`, extkit starts the browser with its own profile folder, `.extkit/profile-<browser>` in your project, and keeps it between runs. Log in once and the session stays. To use another folder, set `webExt.chromiumProfile` (Chrome, Edge, Opera) or `webExt.firefoxProfile` in `extkit.config.ts`. Add `.extkit/` to `.gitignore`; `extkit doctor --fix` does this for you.

### Which Chrome or Firefox does it use?

The one it finds on your machine, unless you pass `--chromium-binary` or `--gecko-binary`, set `webExt.binaries`, or install one with `extkit install-browser chrome`. The order is in [Dev Server & Live Reload](/guide/essentials/dev-and-testing#choosing-which-browser-binary-runs).

### The dev manifest has permissions I did not write. Is that a bug?

No. Only the dev build adds them, and they are not in the production build:

- `scripting`, and the sites your content scripts match as host permissions. Without them the background worker cannot find your open tabs or put the new content script into them, so a saved content script would do nothing.
- A fixed `key`, stored in `.extkit/dev-key.txt`, so the extension keeps the same ID between runs and your browser keeps its storage.

### I saved a file and my UI shows up twice

A saved content script is put into open tabs again without a reload. The old copy is told to stop first, but only what you registered through the context (`ctx.addEventListener`, `ctx.setInterval`, `ctx.onInvalidated`) is cleaned up. A bare `setInterval`, or a listener on a global object, keeps running in the old copy. Move those onto `ctx`. See [Content Scripts](/guide/essentials/content-scripts#the-context).

### The console says "Extension context invalidated"

The extension was reloaded or updated while a page with the old content script was open, and the old script called an extension API. In development, a reload does this to every open tab. Reload the tab. In your code, use `ctx.isValid` and `ctx.onInvalidated` so the old copy stops.

### A background change reloads the whole extension. Can it be faster?

Not in a way that is safe. A service worker cannot be swapped in place, so a changed background (or a changed manifest) reloads the extension. Changes to a popup, options page or content script are cheaper. extkit works out which part your change touched, including through shared imports, and does the smallest reload. The save summary tells you why. See [Dev Server & Live Reload](/guide/essentials/dev-and-testing).

## Build

### The build fails with `MISSING_PERMISSION`

Your code calls an extension API that needs a permission the manifest does not have. Without the permission, the call fails at runtime. The message names the file, the line and the permission. Add the permission to `manifest.permissions` in `extkit.config.ts` (or run `extkit audit --fix`). If the call is optional, move the permission to `optional_permissions` and ask for it with `chrome.permissions.request()`.

To build anyway, set `checks: { failOn: [] }`. To switch all checks off, set `checks: { level: "off" }`. In `extkit dev` the finding is printed and the server keeps running. See [Build Checks](/guide/essentials/build-checks).

### Why does the build warn about a "large" background, page or content script?

A background script is parsed again each time the browser wakes the service worker. A popup or options page downloads and runs all its JavaScript each time it opens. A content script is added to every matching page. The warning lists the biggest packages, and often suggests a lighter one. Raise `checks.backgroundKb`, `checks.pageKb` or `checks.contentScriptKb` if the size is intended, or load rarely used code with `import()`. See [Build Checks](/guide/essentials/build-checks#size-advice).

### Chrome says "Cannot load extension ... Filenames starting with "_" are reserved"

Chrome refuses an extension that has a file or folder in its root whose name starts with `_` (except the ones it defines itself, like `_locales`). Rename it. If it comes from your `public/` folder, rename the source file. (extkit's own dev client used to do this; it is now `extkit-reload.js`.)

### How do I get a different manifest for each browser?

Set `manifest` in `extkit.config.ts` to a function that receives the target. See [Target Browsers](/guide/essentials/target-browsers) and [Manifest & Permissions](/guide/essentials/manifest-and-permissions).

### Which flags make a build smaller or faster?

`--drop-console` removes `console` calls. `--analyze` reports what is in the bundle. `--affected` and `--changed <files>` rebuild only what your changes reach. See [API Reference](/api/).

## Content scripts

### Why are my content script's styles not applied inside my widget?

If you draw the widget with `createShadowRootUi`, the page's CSS cannot reach it, and CSS added to the page's `<head>` cannot either. That includes styles a component library adds on its own. Set `cssInjectionMode: "ui"`, pass the CSS through the `css` option, and tell the library to put its styles inside the shadow root. See [Content Scripts](/guide/essentials/content-scripts#shadow-dom-createshadowrootui).

### My widget's text is the wrong size on some sites

`rem` follows the page's root font size, and the page controls it. In a shadow root, extkit converts `rem` to pixels using 16 as the base. Change it with `remBasePx`, or pass `remBasePx: false` to keep `rem`.

### My content script does not run again when a single-page app changes page

The page changed its URL without loading a new document, so the browser does not run the script again. Listen for `wxt:locationchange` through the context. See [Content Scripts](/guide/essentials/content-scripts#pages-that-change-url-without-reloading).

### Can a content script read the page's JavaScript variables?

Not from the default isolated world. Use `world: "MAIN"`, or add a script to the page with `injectScript`. See [Content Scripts](/guide/essentials/content-scripts#isolated-world-and-main-world).

## Other

### Is there documentation for LLMs?

Yes: [`llms.txt`](/llms.txt) lists the pages, and the [MCP Server](/guide/essentials/mcp-server) lets an assistant build, audit and inspect your project. See [AI Access](/guide/essentials/ai-access).

### Where do I report a bug or ask something not covered here?

On [GitHub](https://github.com/UnarchiveTech/ExtKitJS/issues). `extkit doctor` prints the details worth pasting.

## See also

- [Introduction](/guide/introduction)
- [How It Works](/guide/how-it-works)
- [Upgrading](/guide/upgrading)
- [Build Checks](/guide/essentials/build-checks)
