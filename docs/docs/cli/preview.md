# extkit preview and extkit start

## `extkit start`

```bash
extkit start [dir]
```

Makes a production build, then opens it in a browser. It is `build` plus launch, with no file watching or reload. Use `extkit dev --open` while you work, and `start` to try the build you would ship. `--chromium-binary` and `--gecko-binary` choose the browser program.

## `extkit preview`

```bash
extkit preview [dir] [--port <n>]
```

Makes a production build and serves the output folder at `http://127.0.0.1:<port>/`. It serves the files only; it does not load the extension into a browser. A missing file returns `404`, and `/` returns `manifest.json`. Without `--port`, the system picks a free port, which is printed. With `--json` it also prints `{ "outDir", "url" }`. It stops when you press Ctrl+C.

Use it to look at the built HTML pages (popup, options) in an ordinary tab. Extension APIs such as `chrome.storage` do not exist there, so a page that needs them will not work. To test the real extension, use `start` or `dev --open`.
