# extkit dev

```bash
extkit dev [dir]
```

Builds the extension, watches your files and keeps a WebSocket open so the browser reloads when you save. Press Ctrl-C to stop it.

```text
$ extkit dev --open
[extkit dev] watching ./my-extension (ws://127.0.0.1:41233/__extkit_reload) | browser pid 48213
```

By default it opens no browser; load the `dist/<browser>-mv<n>` folder yourself, or pass `--open`.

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

## Event log for scripts and agents

`extkit dev` appends what happens to `.extkit/events.ndjson` (`events-<browser>.ndjson` with several browsers), one JSON object per line, newest last: `build` (with `durationMs`), `build-failed` (with `error`), `reload`, and the extension's own reports (`popup-error`, `content-injection-failed`, and so on). The file is emptied when the session starts and cut to its newest half past 512 KB. Read its last lines after a save to know whether the build worked, without parsing the terminal.

## One pane per browser

`extkit dev -b chrome,firefox --split` shows each browser in its own pane instead of mixing their logs. Side by side on a wide terminal, one above the other on a narrow one. **Tab** and **Shift-Tab** move between panes, **↑/↓** and **PgUp/PgDn** scroll the pane in front, **f** gives it the whole screen, and **q** or **Ctrl-C** stops every browser. Each browser runs as its own `extkit dev`, so `--port n` gives them `n`, `n + 1`, and so on. It needs a terminal; without one the browsers run with their logs mixed, as before.

## Waiting until it is ready

A script or an AI agent that starts `extkit dev` in the background should not guess with `sleep`. When the first build is done and the browser (if you asked for one) is up, `extkit dev` writes `.extkit/ready.json` (and `ready-<browser>.json`), and removes it when it stops:

```bash
extkit dev --open &
extkit wait --timeout 60 --json
```

`extkit wait` prints the file's content and exits `0`; it exits `1` when the time is up or when the session that wrote the file is gone. The file records the process id and the time that process started, so a file left behind by a crashed session is not taken for a live one, even if another program has since been given the same id. It holds `pid`, `browser`, `port`, `origin`, `outDir`, `browserPid`, `extensionId`, `debugPort`, `openedUrl` and `controlSession` (the file to read to talk to the session). `extkit --ai-help` prints every command, its options and these contracts as JSON.

## Talking to a running session

With several browsers, each one gets its own dev server, build folder and profile. With `--port <n>`, the browsers use `n`, `n + 1` and so on. The `reload`, `eval` and `navigate` commands act on the browser that started last.

While `extkit dev` runs, the commands `reload`, `navigate`, `open`, `eval`, `logs`, `storage` and `act` control the browser it started. See [Control Bridge](/guide/essentials/control-bridge).

## See also

- [`extkit start`](/api/#cli-commands): a production build in a browser
- [FAQ](/guide/faq)
