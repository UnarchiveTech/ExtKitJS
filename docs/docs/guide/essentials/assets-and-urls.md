# Assets & URLs

Understanding how `extkit` resolves static files vs. imported assets prevents 404 errors in extension pages and content scripts.

## Three Import Forms

| Import Form | Behavior in Background / UI Pages | Behavior in Content Scripts (`ISOLATED`) | Behavior in `world: "MAIN"` |
| :--- | :--- | :--- | :--- |
| **`import img from "./x.png"`** | Emits asset to `assets/[name]-[hash].png`; resolves to `runtime.getURL(...)` | Copies to `content-scripts/<entry>-<hash>.png`, **rewrites to `browser.runtime.getURL(...)`**, auto-adds to `web_accessible_resources` | Inlined as a `data:<mime>;base64,...` URI (works without `chrome.runtime`) |
| **`import url from "./x.png?url"`** (or `url:` / `data-url:`) | Resolves via `runtime.getURL(...)` and emits asset | Copies to `content-scripts/<entry>-<hash>.png`, **rewrites to `browser.runtime.getURL(...)`**, auto-adds to `web_accessible_resources` | Inlined as a `data:<mime>;base64,...` URI |
| **`import data from "./x.png?inline"`** (or `?raw` for text/CSS) | Binary assets inlined as `data:<mime>;base64,...` URI; text/CSS inlined as string (`?raw` / `?inline`) | Same - **inlined directly in bundle**, zero network fetch and zero WAR entry needed | Works in `MAIN` world too (no `runtime.getURL` needed) |

## `public/` Assets & `web_accessible_resources` (WAR)

* Files in `public/` (and `public/_locales/`, or Plasmo `assets/`) are copied verbatim to `.extension/<target>/`.
* Files or directories prefixed with `_` inside `public/` (e.g. `public/_draft.txt`, `public/_notes/`) are **excluded** from build output, **except `_locales`**.
* **HTML pages (`<link href="/icons/32.png">`, `<script src="./theme.js">`)**: Passed through untouched as external references to the copied `public/` file.
* **JS/TS (`import logo from "/logo.png"`)**: Resolves against `public/` to `runtime.getURL("logo.png")` and auto-adds `"logo.png"` to `web_accessible_resources` when used in ISOLATED content scripts (`MAIN` world inlines as a `data:` URI).
* **Unlisted JS scripts (`*.unlisted.ts`)**: Automatically added to `web_accessible_resources` so `injectScript("/foo.js")` works in both MV2 and MV3. In MV3 the default is `matches: ["<all_urls>"]`, which lets **every website** load the script, so the build prints a warning and `extkit audit` reports `WAR_CODE_ALL_URLS`. Restrict it to the sites that call `injectScript()`:

  ```ts
  export default defineConfig({
    unlistedMatches: ["https://app.example.com/*"],
  });
  ```

  Declaring `manifest.web_accessible_resources` yourself replaces the automatic entry.

```ts
export default {
  manifest: {
    web_accessible_resources: [
      { resources: ["foo.png"], matches: ["https://example.com/*"] },
    ],
  },
};
```

## See also

- [Project Structure](/guide/essentials/project-structure)
- [Entrypoints & Manifest](/guide/essentials/entrypoints)
- [Environment Variables & Build Constants](/guide/essentials/environment-variables)
