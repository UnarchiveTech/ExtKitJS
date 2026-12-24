# extkit dev

```bash
extkit dev [dir]
```

Builds the extension, watches your files and keeps a WebSocket open so the browser reloads when you save. Press Ctrl-C to stop it.

```text
$ extkit dev --open
[extkit dev] watching ./my-extension (ws://127.0.0.1:41233/__extkit_reload) | browser pid 48213
```

By default it opens no browser; load the `.extension/<browser>-mv<n>` folder yourself, or pass `--open`.

| Flag | Meaning |
| :--- | :--- |
| `--open, -o [page]` | Start a browser with the extension loaded. Add `popup`, `options`, `sidepanel`, `newtab`, `devtools` or `sandbox` to open that page |
| `--browser, -b`, `--mv` | Target browser and manifest version. `-b chrome,firefox` runs several browsers at once |
| `--all` | Run every browser in the project's [`targets`](/guide/essentials/configuration) (Safari is skipped). With no `targets`, chrome and firefox |
| `--port, -p <n>` | Port for the dev server. Default: a free port |
| `--chromium-binary <path>`, `--gecko-binary <path>` | Browser to start. See [choosing which browser runs](/guide/essentials/dev-and-testing#choosing-which-browser-binary-runs) |
| `--device [id]` | Run on a connected Android or iOS device |
| `--drop-console`, `--vendor-version`, `--copy-ignore`, `--compile-ignore`, `--save` | Same as [`extkit build`](/cli/build) |

## What a save does

extkit works out which part your change touched and does the smallest reload: a stylesheet is swapped, a popup or options page reloads, a content script is replaced in the open tabs, and a background or manifest change reloads the extension. The summary after each save says which and why. Details: [Dev Server & Live Reload](/guide/essentials/dev-and-testing).

Findings from the [build checks](/guide/essentials/build-checks) are printed a moment after the save, once each. A failing check does not stop the dev server.

The browser profile is kept in `.extkit/profile-<browser>`, so logins survive between runs. See the [FAQ](/guide/faq).

## Talking to a running session

With several browsers, each one gets its own dev server, build folder and profile. With `--port <n>`, the browsers use `n`, `n + 1` and so on. The `reload`, `eval` and `navigate` commands act on the browser that started last.

While `extkit dev` runs, the commands `reload`, `navigate`, `open`, `eval`, `logs`, `storage` and `act` control the browser it started. See [Control Bridge](/guide/essentials/control-bridge).

## See also

- [`extkit start`](/api/#cli-commands): a production build in a browser
- [FAQ](/guide/faq)
