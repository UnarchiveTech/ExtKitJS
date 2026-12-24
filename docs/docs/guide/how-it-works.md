---
description: "What happens between extkit build and the folder you load into a browser, and what extkit dev adds."
---

# How It Works

A short tour of what happens between `extkit build` and the folder you load into a browser, and what `extkit dev` adds. Read it when you want to know why a build is fast, where a file comes from, or where to look when something is wrong.

## A build, step by step

`extkit build` runs these stages in order. `extkit build --analyze` prints how long each took (`config`, `discover`, `passes`, `assets`, `manifest`, `swap`).

1. **Config.** Loads `extkit.config.{ts,js,mjs,jsonc,json,toml}`, resolves `tsconfig.json` paths and aliases, and runs your [modules](/guide/essentials/modules) and the `config:resolved` hook. See [Configuration & Hooks](/guide/essentials/configuration).
2. **Discover.** Scans `entrypoints/` and reads each file's static options (`matches`, `runAt`, `world`, `format`, and so on) by parsing it, **without running it**. That is why those options must be plain values in the file. See [Entrypoints & Manifest](/guide/essentials/entrypoints).
3. **Passes.** Bundles with `Bun.build()`, as several independent passes that run at the same time: the background script, the HTML pages (popup, options and the rest, which share chunks), each content script (or a batch of them), unlisted scripts, and workers.
4. **Assets, icons and manifest.** Copies `public/`, compiles `locales/*.json` into `_locales/`, resizes icons, then builds `manifest.json` from your config, your entrypoints and what the passes produced, so the manifest lists exactly what exists.
5. **Swap.** Everything was written to a staging folder. Only now is it moved over the old output, in one step, so a failed build never leaves a half-written `dist/`.
6. **Checks.** Runs the [build checks](/guide/essentials/build-checks) on the result: permissions against the code, cross-browser problems, size advice, and what changed since the last release.

The result is `.extension/<browser>-mv<n>`, for example `.extension/chrome-mv3`.

### Why rebuilds are fast

Each pass records which files it read. On the next build a pass is skipped when none of those files changed, and its earlier output is reused. A change to `package.json`, `tsconfig.json`, `extkit.config.*` or a `.env` file invalidates all passes, because any of them can change what every file compiles to. Several browsers built in one run share some of these caches.

## What `extkit dev` adds

1. It builds with a small reload client added to the background script and to each HTML page. The client opens a WebSocket back to the dev server.
2. It watches your files. On a save it rebuilds, and the build reports which passes ran because of that file.
3. It picks the smallest reload that is safe from that report: swap a stylesheet, reload the page, replace a content script in the open tabs, or reload the whole extension. A manifest change or a rebuilt background always reloads the extension.
4. It sends the message, then prints the build checks. They run after the reload so a save does not wait for them.
5. With `--open` it starts a browser with its own profile and loads the extension.
6. It opens a local, token-protected control channel, so `extkit reload`, `eval`, `logs` and the others can drive that browser. See [Control Bridge](/guide/essentials/control-bridge).

The dev build differs from the production one: the reload client, the extra `scripting` permission and host permissions that let it re-inject content scripts, and a fixed extension ID. None of that is in `extkit build`.

## Where things live

| Path | What it is |
| :--- | :--- |
| `entrypoints/` | Your extension's entry files |
| `public/` | Files copied unchanged to the output |
| `locales/` | Translations, compiled into `_locales/` |
| `.extension/<browser>-mv<n>` | The build you load or pack |
| `.extkit/` | Everything extkit keeps for you: caches, the dev key, the control session, the last published manifest per store. Not committed |
| `.extkitrc.json` | Defaults saved by `--save` |

You can delete `.extkit/` and the next run recreates it, with a new dev extension ID. Keep `.extkit/last-published-manifest*.json` if you rely on the release diff, because that file is how the next release knows what was published.

## Supporting code

- **Browsers.** Chrome, Edge and Opera load unpacked builds over the Chrome DevTools Protocol. Firefox uses WebDriver BiDi. Both are used by `extkit dev --open` and `extkit test`.
- **Static analysis.** `oxc-parser` reads your code for entrypoint options and for the extension APIs you call, which is how the permission checks work. It is the only runtime dependency.
- **Packing and publishing.** `pack` makes a reproducible archive after the audit, and `publish` talks to each store's API. See [Publishing](/guide/essentials/publishing).

## See also

- [Project Structure](/guide/essentials/project-structure)
- [Build Checks](/guide/essentials/build-checks)
- [Upgrading](/guide/upgrading)
