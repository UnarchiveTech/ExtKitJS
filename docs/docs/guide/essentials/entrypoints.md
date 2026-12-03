# Entrypoints & Manifest

`bunext` discovers extension entrypoints automatically under `entrypoints/` (or `src/entrypoints/` when `srcDir: "src"`). You never hand-write a `manifest.json` — `bunext` generates it from the files it finds and the options you declare inside them.

## Folder Structure

Inside `entrypoints/`, an entrypoint is either a single file or a directory with an `index` file:

:::code-group

```text [Single File]
📂 entrypoints/
   📄 {name}.{ext}
```

```text [Directory]
📂 entrypoints/
   📂 {name}/
      📄 index.{ext}
```

:::

When using a directory, you can place related files next to `index` — they will not be treated as entrypoints themselves:

```text
📂 entrypoints/
   📂 popup/
      📄 index.html     ← entrypoint
      📄 main.ts
      📄 style.css
   📂 content/
      📄 index.ts       ← entrypoint
      📄 style.css
```

:::warning
Do **not** put files related to an entrypoint directly inside `entrypoints/`. `bunext` treats every file there as an entrypoint and will try to build it, usually producing an error. Use a directory instead.
:::

Entrypoints must be **zero or one level deep** — `entrypoints/a/b/index.ts` is not discovered. Use a dotted name instead (`a.b.content.ts`).

## Unlisted Entrypoints

Web extensions have two kinds of entrypoints:

1. **Listed** — referenced in `manifest.json` (popup, background, content scripts, …).
2. **Unlisted** — shipped as files but not listed in the manifest (welcome pages, injected scripts).

Throughout these docs, listed entrypoints are referred to by name. Unlisted files are emitted to `outDir` and, for HTML, added to `web_accessible_resources` automatically.

## Defining Manifest Options

Most listed entrypoints accept options. With `bunext` you declare them **inside the entrypoint file itself** rather than in a separate manifest — `bunext` reads them at build time with `oxc-parser` (no code is executed in Node/Bun).

For JS/TS entrypoints, pass an options object to the `define*` helper:

```ts [entrypoints/content.ts]
export default defineContentScript({
  matches: ["*://*.example.com/*"],
  runAt: "document_idle",
  main(ctx) { /* … */ },
});
```

For HTML entrypoints, options are set as `<meta>` tags in `<head>`:

```html
<meta name="manifest.include" content="['chrome', 'firefox']" />
<meta name="manifest.exclude" content="['safari']" />
```

## Entrypoint Kinds

Each row links to the relevant Chrome / MDN reference. Filename patterns are shown as glob-like templates (`{name}` is any identifier).

### Background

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

On Chrome MV3 the background becomes a service worker (`type: "module"`); on Firefox / MV2 it is emitted as a classic script (`background.scripts`). Keep runtime code inside the `main`/callback — `bunext` imports this file during the build.

### Content Scripts

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/content_scripts/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts)

| Pattern | Output |
| :--- | :--- |
| `content.[jt]sx?` | `content-scripts/content.js` |
| `content/index.[jt]sx?` | `content-scripts/content.js` |
| `{name}.content.[jt]sx?` | `content-scripts/{name}.js` |
| `{name}.content/index.[jt]sx?` | `content-scripts/{name}.js` |

```ts
import { defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["https://*.example.com/*"],
  runAt: "document_idle",       // document_start | document_end | document_idle
  allFrames: false,
  world: "ISOLATED",            // ISOLATED | MAIN
  registration: "manifest",     // manifest | runtime
  cssInjectionMode: "ui",      // manifest | manual | ui
  format: "esm",                // esm | iife
  main(ctx) { /* … */ },
});
```

#### Content Script Modes

- **`cssInjectionMode: "ui"` + `createShadowRootUi()`** — keeps CSS out of `manifest.json` and splits `@property`, `@font-face`, and `:root` rules cleanly via `splitShadowRootCss()`.
- **`format: "esm"`** — emits `content-scripts/chunks/<name>.js` with a lightweight IIFE loader that imports via `chrome.runtime.getURL(...)`, and adds the chunk to `web_accessible_resources`.
- **`registration: "runtime"`** — excludes the script from static `manifest.content_scripts` so you can register it on demand with `registerRuntimeContentScript()`.

### Popup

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

### Options

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/options/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/options_ui)

| Pattern | Output |
| :--- | :--- |
| `options.html` | `options.html` |
| `options/index.html` | `options.html` |

### Side Panel

[Chrome Docs](https://developer.chrome.com/docs/extensions/reference/sidePanel/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/user_interface/Sidebars)

| Pattern | Output |
| :--- | :--- |
| `sidepanel.html` | `sidepanel.html` |
| `sidepanel/index.html` | `sidepanel.html` |
| `{name}.sidepanel.html` | `{name}.html` |
| `{name}.sidepanel/index.html` | `{name}.html` |

In Chrome, side panels use the `side_panel` API; Firefox uses `sidebar_action`.

### New Tab

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/override/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_url_overrides)

| Pattern | Output |
| :--- | :--- |
| `newtab.html` | `newtab.html` |
| `newtab/index.html` | `newtab.html` |

### Devtools

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/devtools/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/devtools_page)

| Pattern | Output |
| :--- | :--- |
| `devtools.html` | `devtools.html` |
| `devtools/index.html` | `devtools.html` |

### Sandbox

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/manifest/sandbox/)

| Pattern | Output |
| :--- | :--- |
| `sandbox.html` | `sandbox.html` |
| `sandbox/index.html` | `sandbox.html` |
| `{name}.sandbox.html` | `{name}.html` |
| `{name}.sandbox/index.html` | `{name}.html` |

### Bookmarks / History Overrides

[Chrome Docs](https://developer.chrome.com/docs/extensions/mv3/override/) · [Firefox Docs](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_url_overrides)

| Pattern | Output |
| :--- | :--- |
| `bookmarks.html` / `bookmarks/index.html` | `bookmarks.html` |
| `history.html` / `history/index.html` | `history.html` |

### Offscreen

| Pattern | Output |
| :--- | :--- |
| `offscreen.html` | `offscreen.html` |
| `offscreen/index.html` | `offscreen.html` |

Emits the HTML and auto-adds the `"offscreen"` permission (MV3).

### Declarative Net Request (`*.dnr.ts`)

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

Compiled to JSON and wired into `declarative_net_request.rule_resources`. `bunext` auto-adds the `declarativeNetRequest` permission when a `*.dnr.ts` exists.

### Unlisted Entrypoints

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

### Shadow DOM UI (`createShadowRootUi`)

Isolate extension UI styles from host pages:

```ts
import { createShadowRootUi, defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["<all_urls>"],
  cssInjectionMode: "ui",
  async main() {
    const ui = await createShadowRootUi({
      name: "bunext-widget",
      position: "inline",
      onMount(container) {
        const el = document.createElement("div");
        el.textContent = "Injected via Shadow DOM";
        container.append(el);
        return el;
      },
    });
    ui.mount();
  },
});
```

## Icons & Static Assets

- **`assets/icon.png` (or `public/icon.png`)**: automatically resized to `16`, `32`, `48`, `64`, and `128`px PNGs via `Bun.Image` and wired into `manifest.icons` (and `action.default_icon`).
- **`.wasm` assets**: automatically adds `'wasm-unsafe-eval'` to `content_security_policy` and registers content-script `.wasm` files in `web_accessible_resources`. See the [WebAssembly guide](/wasm).
- **`public/`**: files copied verbatim into `outDir` without hashing.
- **`?url` / `?inline` imports**: supported for assets (see [Assets & URLs](/guide/essentials/assets-and-urls)).

## See Also

- [Project Structure](/guide/essentials/project-structure)
- [Manifest & Permissions](/guide/essentials/manifest-and-permissions)
- [Target Browsers](/guide/essentials/target-browsers)
- [Configuration & Hooks](/guide/essentials/configuration)
