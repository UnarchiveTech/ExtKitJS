---
name: extkitjs
description: Build, test, audit and publish cross-browser extensions (Chrome, Firefox, Edge, Safari, MV2/MV3) with ExtKitJS, a Bun-native toolchain. Use when a project has an extkit.config.ts or imports "extkitjs", or when the user asks for a browser extension built with Bun.
---

# ExtKitJS

ExtKitJS (`extkitjs`, CLI `extkit`) builds browser extensions with Bun. It needs Bun >= 1.5. The manifest is generated from the files in `entrypoints/`; never write `manifest.json` by hand.

## Commands

Run `extkit help` for the full list. `doctor`, `audit` and the live commands (`reload`, `logs`, `eval`, ...) take `--json` for machine-readable output.

| Task | Command |
| --- | --- |
| New project | `extkit init [dir] --template <vanilla-ts\|react-ts\|vue-ts\|svelte-ts\|solid-ts\|webmcp>` |
| Dev server with live reload | `extkit dev [dir] [--browser chrome\|firefox] [--mv 2\|3] [--open]` |
| Production build | `extkit build [dir] [--browser <b>] [--mv <v>]` (`--all` builds every target) |
| Check everything in one pass (build, audit, browser load, tests) | `extkit loop [dir] [--json]`: every problem is an issue with a code and a fix; run again until `ok` is true |
| Tests | `extkit test [dir]` |
| Store-readiness audit | `extkit audit [dir] [--fix] [--shrink] [--json]` |
| Toolchain and project health | `extkit doctor [dir] [--json]` |
| Store package | `extkit pack [dir]` |
| Generate `#imports` types | `extkit prepare [dir]` |
| Download a test browser | `extkit install-browser chrome` or `extkit install-browser firefox` |
| Migrate from another tool | `extkit migrate [dir] --from <wxt\|plasmo\|extension.js\|crxjs\|...>` |

Output goes to `.extension/<browser>-mv<version>/` by default.

## Project layout

```text
extkit.config.ts        configuration (defineConfig from "extkitjs")
entrypoints/            one file or one folder per entrypoint
  background.ts         service worker / background script
  popup/index.html      popup
  options/index.html    options page
  content.ts            content script (or content/index.ts)
assets/icon.png         source for the generated icons
locales/                translations, if the i18n module is used
public/                 copied as is into the build
```

With `srcDir: "src"` everything above moves under `src/`. A file directly inside `entrypoints/` is an entrypoint, so put helper files in a folder or outside it.

## Writing code

```ts
// entrypoints/background.ts
import { defineBackground } from "extkitjs";
export default defineBackground(() => { /* ... */ });

// entrypoints/content.ts
import { defineContentScript } from "extkitjs";
export default defineContentScript({
  matches: ["https://example.com/*"],
  main(ctx) { /* ctx.onInvalidated(cleanup) */ },
});
```

- Runtime helpers (`browser`, `storage`, `i18n`) come from `extkitjs/client`, or from `#imports`.
- Content script options (`matches`, `runAt`, `world`, `allFrames`) are read from the `defineContentScript` call. Put everything else, such as `permissions`, in `manifest` in the config.
- Typed storage: `storage.defineItem("local:key", { fallback })`. Analytics: `extkitjs/analytics`.

## Config

```ts
import { defineConfig } from "extkitjs";
import autoIcons from "extkitjs/modules/auto-icons";

export default defineConfig({
  manifest: { name: "My extension", version: "1.0.0", permissions: ["storage"] },
  modules: [autoIcons()],
  hooks: { "build:done": (r) => console.log(r.outputs.length) },
});
```

`manifest` can be a function of `{ browser, manifestVersion, mode }`. First-party modules: `extkitjs/modules/auto-icons`, `extkitjs/modules/analytics`, `extkitjs/modules/i18n`. A custom module is `defineExtkitModule` from `extkitjs/modules`.

## Working loop for an agent

1. `extkit doctor --json` once, to see what is missing.
2. Edit code, then `extkit build`. A failed build exits non-zero and prints the reason.
3. `extkit audit --json` before finishing. Fix findings by code (see the docs page "Audit & Doctor Codes").
4. With `extkit dev` running in another process, control it from the shell: `extkit reload`, `extkit logs`, `extkit eval "<js>"`, `extkit navigate <url>`. These read `.extkit/control-session.json`, so run them from the project.

## Rules

- Use `extkit` commands, not a hand-rolled Bun build.
- Do not edit `.extension/` or `.extkit/`.
- Do not use `eval` or `new Function` in extension code: Chrome's MV3 CSP blocks them.
- Never put store credentials in the repo. Publishing reads environment variables (see the docs page "Environment & Credentials"); do not run `extkit publish` unless the user asks.
- Ask before adding a permission the user did not mention.

## More

Docs: https://docs.extkitjs.dev (every page is also in `llms.txt`). Source: https://github.com/UnarchiveTech/ExtKitJS.
