# Content Scripts

A content script runs inside a web page. This page covers writing one: the context object, matching and timing, CSS, the three UI helpers, the two worlds, and pages that change their URL without reloading. The file names are in [File names](#file-names) below.

```ts
// entrypoints/example.content.ts
import { defineContentScript } from "extkitjs/client";

export default defineContentScript({
  matches: ["https://*.example.com/*"],
  main(ctx) {
    console.log("running on", location.href);
  },
});
```

## File names

| Pattern | Output |
| :--- | :--- |
| `content.[jt]sx?` | `content-scripts/content.js` |
| `content/index.[jt]sx?` | `content-scripts/content.js` |
| `{name}.content.[jt]sx?` | `content-scripts/{name}.js` |
| `{name}.content/index.[jt]sx?` | `content-scripts/{name}.js` |

Every pattern also works as a folder with an `index` file inside. Keep the script's styles and helpers in that folder. The options go in the `defineContentScript` call, as shown above, and are read at build time without running the file. See [Entrypoints & Manifest](/guide/essentials/entrypoints#defining-manifest-options).

## The context

`main` receives a context. Use it for anything that should stop when the extension is reloaded or updated. After that happens the old script keeps running in open tabs, and any call to the `chrome` API in it throws "Extension context invalidated".

| Member | What it does |
| :--- | :--- |
| `ctx.isValid` / `ctx.isInvalid` | Whether the extension is still there |
| `ctx.signal` | An `AbortSignal` that aborts when the context is invalidated. Pass it to `fetch` or `addEventListener` |
| `ctx.onInvalidated(cb)` | Run `cb` on invalidation. Returns a function that removes the callback |
| `ctx.setTimeout`, `ctx.setInterval`, `ctx.requestAnimationFrame` | Same as the globals, but cancelled on invalidation |
| `ctx.addEventListener(target, type, listener, options)` | Same as `target.addEventListener`, and removed on invalidation |
| `ctx.invalidate()` | End the context yourself |

```ts
main(ctx) {
  ctx.addEventListener(window, "scroll", onScroll);
  ctx.setInterval(refresh, 5_000);
  ctx.onInvalidated(() => observer.disconnect());
}
```

**Size:** the context costs about 2 KB per content script. When `main` is written in place with no parameters (`main() {}`, `main: () => {}`), the build knows `ctx` cannot be used and leaves the context code out, so a small script stays small (a 2,479 B script measured 155 B). Write `main(ctx)` only when you use it. If you pass `main` by name (`main: run`), the build cannot tell, and keeps the context.

In `extkit dev`, a saved content script is replaced in open tabs without a page reload. The old copy is invalidated first, so everything registered through `ctx` is cleaned up. Anything you attached some other way (a bare `setInterval`, a listener on a long-lived object) stays and runs twice. That is the usual reason a UI appears twice after a save.

## Matching and timing

| Option | Meaning |
| :--- | :--- |
| `matches` | Required. [Match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns) |
| `excludeMatches`, `includeGlobs`, `excludeGlobs` | Narrow the match |
| `runAt` | `document_start`, `document_end` or `document_idle` (default) |
| `allFrames` | Also run in iframes |
| `matchAboutBlank`, `matchOriginAsFallback` | Include `about:blank` and similar frames |
| `world` | `ISOLATED` (default) or `MAIN`, see [below](#isolated-world-and-main-world) |
| `registration` | `manifest` (default) lists the script in `manifest.json`. `runtime` leaves it out so you register it with `registerRuntimeContentScript()` |
| `format` | `iife` (default) or `esm`, see [Sharing Code with Content Scripts](/guide/essentials/content-script-esm) |

To check a URL against a pattern in your own code, use `MatchPattern`:

```ts
import { MatchPattern } from "extkitjs/client";

const pattern = new MatchPattern("https://*.example.com/*");
pattern.includes("https://www.example.com/a"); // true
```

## CSS

Put a stylesheet next to the script and import it:

```ts
import "./style.css";
```

`cssInjectionMode` decides where the CSS goes:

| Mode | Result |
| :--- | :--- |
| `manifest` (default) | The CSS is listed in `manifest.json` and applies to the page. It can change the page's own look |
| `ui` | The CSS stays out of the manifest and is applied inside the Shadow DOM UI you create with `createShadowRootUi` |
| `manual` | The CSS is not listed in the manifest either; you add it yourself |

Use `ui` for any interface you draw on a page you do not control, so the page's styles cannot reach it and yours cannot reach the page.

## Showing a UI

All three helpers take the context, so the UI is removed when the context ends.

### Shadow DOM: `createShadowRootUi`

The page's CSS cannot reach it and yours cannot leak out. This is the right default.

```ts
import { createShadowRootUi, defineContentScript } from "extkitjs/client";
import css from "./style.css?inline";

export default defineContentScript({
  matches: ["https://example.com/*"],
  cssInjectionMode: "ui",
  async main() {
    const ui = await createShadowRootUi({
      name: "my-widget",
      position: "inline",
      anchor: "#sidebar",
      css,
      onMount(container) {
        container.textContent = "Hello from the extension";
      },
    });
    ui.mount();
  },
});
```

Useful options: `anchor` (a selector, an element or a function), `position` (`inline` or `overlay`), `mode` (`open` or `closed`), and `remBasePx` (see below). `ui.mount()` and `ui.remove()` are yours to call. How the styles reach the shadow root depends on the browser; see [Where the CSS goes](#where-the-css-goes).

#### Where the CSS goes

The `css` option is applied to the shadow root as a constructed stylesheet (`adoptedStyleSheets`) when the browser lets a content script use it: Chromium, Safari, and Firefox 153 or later. Older Firefox hides `adoptedStyleSheets` from content scripts, so there the CSS is added as a `<style>` element instead. A page's strict `style-src` does not affect either way: Chrome, Safari and Firefox 162 all painted the UI on a `style-src 'none'` page with both methods (tested with `examples/shadow-css-csp`). Safari 27.3 used the constructed stylesheet (`adoptedStyleSheets`) itself, as did Chrome and Firefox 162. `@property` and `@font-face` rules are still placed in the document, because they do not work inside a shadow root.

**`rem` units.** A `rem` inside a shadow root follows the page's root font size, which the page controls. So `rem` values in `css` are converted to pixels using 16 as the base. Pass `remBasePx: 14` to change the base, or `remBasePx: false` to keep `rem`.

**Libraries that add their own `<style>` tags** put them in the page's `<head>`, outside the shadow root, so they have no effect. Tell the library to put its styles inside the shadow root (most have a "container" or "insert" option), or use an integrated UI.

### Integrated: `createIntegratedUi`

The UI is part of the page's DOM and the page's CSS applies to it. Use it when you want to look like the page.

```ts
const ui = createIntegratedUi(ctx, {
  anchor: ".toolbar",
  append: "first", // last | first | replace | before | after
  onMount(container) {
    container.textContent = "Extra button";
  },
});
ui.mount();
```

`position` can be `overlay` (fixed to the top left) or `modal` (fixed, covering the page).

### Iframe: `createIframeUi`

An extension page in an `<iframe>`. The page's CSS and scripts cannot touch it, and it can use every extension API. A website can only load an extension page that is listed under `web_accessible_resources`, so list it in your manifest.

```ts
const ui = createIframeUi(ctx, { page: "panel.html", position: "overlay" });
ui.mount();
```

## Isolated world and main world

By default a content script runs in the **isolated world**: it sees the page's DOM but not the page's JavaScript variables, and the page cannot see yours. That is what you want almost always.

To read or change the page's own JavaScript (for example a framework's global), you need the **main world**. There are two ways:

- Set `world: "MAIN"` on the content script. The script then runs in the page and has no extension APIs.
- Keep the content script isolated and call `injectScript("injected.js")` to add a script to the page. Write that file as an [unlisted script](/guide/essentials/entrypoint-reference#unlisted-entrypoints). Use `injectScript(path, { keepInDom: true })` to leave the tag in the DOM. Talk to it with `window.postMessage` or custom events.

## Pages that change URL without reloading

Single-page apps change the URL with the History API, so your content script does not run again. Listen for the `wxt:locationchange` event through the context:

```ts
main(ctx) {
  const run = (url: URL) => {
    if (new MatchPattern("https://example.com/watch/*").includes(url)) mount();
  };

  run(new URL(location.href));
  ctx.addEventListener(window, "wxt:locationchange", (event) => {
    run((event as unknown as { newUrl: URL }).newUrl);
  });
}
```

The event carries `newUrl` and `oldUrl` as `URL` objects, and also as `detail.newUrl` and `detail.oldUrl`. It fires for `pushState`, `replaceState`, `popstate` and `hashchange`. (The name starts with `wxt:` on purpose, so code written for WXT keeps working.)

To mount a Shadow DOM UI when an element appears and remove it when the element goes away, pass `watch: true` to `createShadowRootUi` together with an `anchor`.

## See also

- [Entrypoints & Manifest](/guide/essentials/entrypoints): how entrypoints are found
- [Entrypoint Reference](/guide/essentials/entrypoint-reference): every other kind of entrypoint
- [Sharing Code with Content Scripts](/guide/essentials/content-script-esm): `format: "esm"`
- [Dev Server & Live Reload](/guide/essentials/dev-and-testing): what happens to a content script when you save
- [FAQ](/guide/faq)
