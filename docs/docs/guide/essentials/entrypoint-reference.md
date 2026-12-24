# Entrypoint Reference

Every kind of entrypoint, with the file names that create it and the file it produces. Filename patterns are shown as glob-like templates (`{name}` is any identifier). Each section links to the Chrome and MDN references. For how files are discovered and how options are declared, see [Entrypoints & Manifest](/guide/essentials/entrypoints). Content scripts have their own page: [Content Scripts](/guide/essentials/content-scripts).

## Background

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/manifest/background/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) · [MDN background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Background_scripts)

| Pattern | Output |
| :--- | :--- |
| `background.[jt]s` | `background.js` |
| `background/index.[jt]s` | `background.js` |

```ts
import { defineBackground } from "#imports";

export default defineBackground(() => {
  // Runs when the background is loaded. Cannot be async at the top level.
  chrome.action.onClicked.addListener(() => { /* … */ });
});
```

On Chrome MV3 the background becomes a service worker (`type: "module"`); on Firefox / MV2 it is emitted as a classic script (`background.scripts`). Keep runtime code inside the `main`/callback - `extkit` imports this file during the build.

## Popup

[Chrome Docs](https://developer.chrome.com/docs/extensions/reference/action/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/action)

| Pattern | Output |
| :--- | :--- |
| `popup.html` | `popup.html` |
| `popup/index.html` | `popup.html` |

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>My Extension</title>
  </head>
  <body>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`<title>` sets `action.default_title`. Add `manifest.default_icon` as a `<meta>` tag to override icons.

## Options

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/options/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/options_ui)

| Pattern | Output |
| :--- | :--- |
| `options.html` | `options.html` |
| `options/index.html` | `options.html` |

## Side Panel

[Chrome Docs](https://developer.chrome.com/docs/extensions/reference/sidePanel/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/user_interface/Sidebars)

| Pattern | Output |
| :--- | :--- |
| `sidepanel.html` | `sidepanel.html` |
| `sidepanel/index.html` | `sidepanel.html` |
| `{name}.sidepanel.html` | `{name}.html` |
| `{name}.sidepanel/index.html` | `{name}.html` |

In Chrome, side panels use the `side_panel` API; Firefox uses `sidebar_action`.

## New Tab

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/override/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_url_overrides)

| Pattern | Output |
| :--- | :--- |
| `newtab.html` | `newtab.html` |
| `newtab/index.html` | `newtab.html` |

## Devtools

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/devtools/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/devtools_page)

| Pattern | Output |
| :--- | :--- |
| `devtools.html` | `devtools.html` |
| `devtools/index.html` | `devtools.html` |

## Sandbox

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/manifest/sandbox/)

| Pattern | Output |
| :--- | :--- |
| `sandbox.html` | `sandbox.html` |
| `sandbox/index.html` | `sandbox.html` |
| `{name}.sandbox.html` | `{name}.html` |
| `{name}.sandbox/index.html` | `{name}.html` |

## Bookmarks / History Overrides

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/override/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_url_overrides)

| Pattern | Output |
| :--- | :--- |
| `bookmarks.html` / `bookmarks/index.html` | `bookmarks.html` |
| `history.html` / `history/index.html` | `history.html` |

## Offscreen

| Pattern | Output |
| :--- | :--- |
| `offscreen.html` | `offscreen.html` |
| `offscreen/index.html` | `offscreen.html` |

Emits the HTML and auto-adds the `"offscreen"` permission (MV3).

## Declarative Net Request (`*.dnr.ts`)

[Chrome Docs](https://developer.chrome.com/docs/extensions/reference/declarativeNetRequest/) · [MDN](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/declarativeNetRequest)

| Pattern | Output |
| :--- | :--- |
| `*.dnr.ts` | `rules/<name>.json` |

```ts
import { defineNetRules } from "#imports";

export default defineNetRules([
  {
    id: 1,
    priority: 1,
    action: { type: "block" },
    condition: { urlFilter: "||tracker.example.com^", resourceTypes: ["script"] },
  },
]);
```

Compiled to JSON and wired into `declarative_net_request.rule_resources`. `extkit` auto-adds the `declarativeNetRequest` permission when a `*.dnr.ts` exists.

## Unlisted Entrypoints

Unlisted entries are emitted as files but not added to `manifest.json`.

| Pattern | Output |
| :--- | :--- |
| `{name}.html` / `{name}/index.html` | `{name}.html` |
| `{name}.[jt]sx?` / `{name}/index.[jt]sx?` | `{name}.js` |
| `{name}.(css\|scss\|sass\|less\|styl)` | `{name}.css` |
| `content.(css\|…)` / `content/index.(css\|…)` | `content-scripts/content.css` |
| `{name}.content.(css\|…)` | `content-scripts/{name}.css` |

Unlisted HTML is added to `web_accessible_resources`. At runtime, access them via `chrome.runtime.getURL('/{name}.html')`.

```ts
export default defineUnlistedScript(() => {
  document.querySelectorAll("a").forEach((a) => { /* … */ });
});
```

## See Also

- [Entrypoints & Manifest](/guide/essentials/entrypoints)
- [Content Scripts](/guide/essentials/content-scripts)
- [Manifest & Permissions](/guide/essentials/manifest-and-permissions)
- [Target Browsers](/guide/essentials/target-browsers)
