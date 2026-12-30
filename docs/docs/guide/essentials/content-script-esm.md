# Sharing Code with Content Scripts

A content script is a classic script: the browser runs one file and it cannot `import` other files. So by default extkit bundles each content script on its own. If your popup and your content script both use React, React is in the extension twice.

`format: "esm"` changes that. The content script becomes a small loader that imports the real script from the extension, and the real script shares chunks with your popup, options page and other pages.

```ts
// entrypoints/panel.content.ts
import { defineContentScript } from "extkitjs/client";
import { mountPanel } from "../src/panel"; // imports React, like the popup does

export default defineContentScript({
  matches: ["https://example.com/*"],
  format: "esm",
  main() {
    mountPanel();
  },
});
```

## What you get

Measured on the CRXJS React playground from the [case studies](/guide/case-studies), after changing its content script from `world: "MAIN"` to `format: "esm"`:

| Build | Total output |
| --- | ---: |
| Default (content script bundled on its own) | 452,612 bytes |
| `format: "esm"` (shared chunk) | 228,378 bytes |

That is about the size CRXJS produces (233 KB). One project, measured once; the saving is the size of whatever the popup and the content script have in common.

## What it costs

- **The script starts a little later.** The loader runs at the time the manifest says, then loads the real script asynchronously. `run_at: "document_start"` is no longer exact for the script's own code. If you need the first possible moment, keep the script classic.
- **The script's files become web-accessible.** The loader can only import files the page is allowed to request, so the script's module, the chunks it uses, and the images, fonts and public files it names are added to `web_accessible_resources`, for the script's `matches` only. Files only the popup uses are not added. A web page can detect that your extension is installed by requesting one of them.
- **Not in the page's own world.** `world: "MAIN"` with `format: "esm"` is an error: a page script has no way to find the extension's files. Use the default `isolated` world, or keep the script classic.
- **Scripts that read `import.meta.env.ENTRYPOINT`** are built on their own (they cannot share, because the value differs per entrypoint).
- **Cached builds.** A build that includes ESM content scripts rebuilds the pages too in `extkit dev`; pages are not restored from the incremental cache.

A strict page CSP (`default-src 'none'`) did not stop the script in Chrome 159 (checked by an opt-in browser test, `test/e2e/esm-shared.e2e.test.ts`). Test your own target pages.

## When it applies

Shared chunks are used when the project has at least one HTML page (popup, options, side panel, ...) or two or more ESM content scripts. A single ESM content script and no pages has nothing to share with, and is built as before into `content-scripts/chunks/<name>.js`.

Output layout (names depend on your entry folder):

```text
content-scripts/panel.js   ← what the manifest lists: the loader
panel.content.js           ← the script itself (web-accessible)
chunks/index-<hash>.js     ← code shared with the popup (web-accessible)
```

## See also

- [Content Scripts](/guide/essentials/content-scripts)
- [Entrypoint Reference](/guide/essentials/entrypoint-reference)
