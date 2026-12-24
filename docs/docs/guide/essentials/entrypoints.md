# Entrypoints & Manifest

`extkit` discovers extension entrypoints automatically under `entrypoints/` (or `src/entrypoints/` when `srcDir: "src"`). You never hand-write a `manifest.json` - `extkit` generates it from the files it finds and the options you declare inside them.

## Folder Structure

Inside `entrypoints/`, an entrypoint is either a single file or a directory with an `index` file:

::: code-group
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

When using a directory, you can place related files next to `index` - they will not be treated as entrypoints themselves:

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

::: warning
Do **not** put files related to an entrypoint directly inside `entrypoints/`. `extkit` treats every file there as an entrypoint and will try to build it, usually producing an error. Use a directory instead.
:::

Entrypoints must be **zero or one level deep** - `entrypoints/a/b/index.ts` is not discovered. Use a dotted name instead (`a.b.content.ts`).

## Unlisted Entrypoints

Web extensions have two kinds of entrypoints:

1. **Listed** - referenced in `manifest.json` (popup, background, content scripts, …).
2. **Unlisted** - shipped as files but not listed in the manifest (welcome pages, injected scripts).

Throughout these docs, listed entrypoints are referred to by name. Unlisted files are emitted to `outDir` and, for HTML, added to `web_accessible_resources` automatically.

## Defining Manifest Options

Most listed entrypoints accept options. With `extkit` you declare them **inside the entrypoint file itself** rather than in a separate manifest - `extkit` reads them at build time with `oxc-parser` (no code is executed in Node/Bun).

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

| Kind | File names | Output | Details |
| :--- | :--- | :--- | :--- |
| Background | `background.ts`, `background/index.ts` | `background.js` | [Reference](/guide/essentials/entrypoint-reference#background) |
| Content script | `content.ts`, `{name}.content.ts` | `content-scripts/{name}.js` | [Content Scripts](/guide/essentials/content-scripts) |
| Popup | `popup.html`, `popup/index.html` | `popup.html` | [Reference](/guide/essentials/entrypoint-reference#popup) |
| Options | `options.html`, `options/index.html` | `options.html` | [Reference](/guide/essentials/entrypoint-reference#options) |
| Side panel | `sidepanel.html`, `{name}.sidepanel.html` | `{name}.html` | [Reference](/guide/essentials/entrypoint-reference#side-panel) |
| New tab | `newtab.html` | `newtab.html` | [Reference](/guide/essentials/entrypoint-reference#new-tab) |
| Devtools | `devtools.html` | `devtools.html` | [Reference](/guide/essentials/entrypoint-reference#devtools) |
| Sandbox | `sandbox.html`, `{name}.sandbox.html` | `{name}.html` | [Reference](/guide/essentials/entrypoint-reference#sandbox) |
| Bookmarks / history | `bookmarks.html`, `history.html` | same name | [Reference](/guide/essentials/entrypoint-reference#bookmarks-history-overrides) |
| Offscreen | `offscreen.html` | `offscreen.html` | [Reference](/guide/essentials/entrypoint-reference#offscreen) |
| Net request rules | `*.dnr.ts` | `rules/{name}.json` | [Reference](/guide/essentials/entrypoint-reference#declarative-net-request-dnr-ts) |
| Unlisted | any other `.html`, `.ts`, `.css` | same name | [Reference](/guide/essentials/entrypoint-reference#unlisted-entrypoints) |

Every file name also works as a folder with an `index` file inside.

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
