# WXT vs. `extkit` Benchmark Results

## Latest run: every framework on its latest release (2026-12-22)

**Environment:** macOS arm64 (Darwin 27.3.0), Bun `1.5.1`, Node `26.15.1`.  
**Versions (all latest on npm that day, installed fresh):** WXT `0.21.5`, Plasmo `0.90.5` (fixture on React `19.3.1`, TypeScript `7.1.2`, `@types/react` `19.3.4`, `@types/chrome` `0.3.10`, `@types/node` `26.6.12`), Extension.js `4.5.1`, CRXJS `@crxjs/vite-plugin` `3.0.0`, `vite-plugin-web-extension` `4.5.1`, Bedframe `@bedframe/core` `0.1.0` / `@bedframe/cli` `0.1.2`, Vite `8.4.5`, `oxc-parser` `0.164.0`, `extkit` built from this checkout (`1.0.0-canary.1`).  
**Method:** `BENCH_ITERATIONS=5`; each tool builds its own fixture with outputs deleted before the first cold sample, then one warm pass; wall time of the subprocess, so it **includes CLI startup**. `extkit` is measured on the WXT fixture and on the untouched Plasmo fixture (two different projects), and on the CRXJS and vite-plugin-web-extension fixtures after `extkit migrate`.

### WXT, Extension.js, Plasmo (`bun run bench:all --install`)

| Tool (fixture) | Cold build (avg, range) | Warm build | Package | Zip | Packages |
| :--- | :---: | :---: | :---: | :---: | :---: |
| WXT | `516 ms` (`458-679`) | `504 ms` | `464 ms` | `2,996 B` | 117 |
| Extension.js | `684 ms` (`396-1,763`) | `407 ms` | n/a | n/a | 138 |
| Plasmo | `1,621 ms` (`1,513-1,692`) | `1,596 ms` | `981 ms` | `80,103 B` | 443 |
| **`extkit` (WXT fixture)** | **`61 ms`** (`58-70`) | **`68 ms`** | **`65 ms`** | **`2,325 B`** | 117 |
| **`extkit` (Plasmo fixture)** | **`83 ms`** (`78-89`) | **`79 ms`** | **`87 ms`** | **`74,299 B`** | 443 |

On the best sample of each: `extkit` is `8.0×` faster than WXT, `6.9×` than Extension.js (`11.2×` on its 5-sample average, because its first build took `1.8 s`), and `19.4×` faster than Plasmo on the same untouched project.

### CRXJS, vite-plugin-web-extension, Bedframe (`bun run bench:frameworks --install`)

| Tool (fixture) | Cold build (range) | Warm build | Package | Zip |
| :--- | :---: | :---: | :---: | :---: |
| CRXJS (Vite) | `247-576 ms` | `240 ms` | n/a | n/a |
| vite-plugin-web-extension | `783-2,574 ms` | `572 ms` | n/a | n/a |
| Bedframe | `167-630 ms` | `214 ms` | n/a | n/a |
| **`extkit` (migrated vite-plugin-web-extension project)** | **`54-86 ms`** | **`55 ms`** | **`64 ms`** | **`2,693 B`** |
| **`extkit` (migrated CRXJS project)** | **`54-61 ms`** | **`60 ms`** | **`64 ms`** | **`2,684 B`** |

On the best sample: `4.6×` faster than CRXJS, `14.6×` than vite-plugin-web-extension, `3.1×` than Bedframe. These fixtures are a few files each; the wide upper ranges are first-run outliers, so read the lower bound.

### webextension-toolbox (webpack) vs `extkit` (`bun run bench:toolbox --install`, 2026-12-24)

**Environment:** macOS arm64, Bun `1.5.1-canary.1`, Node `26.15.1`. webextension-toolbox `7.1.1` (latest on npm), webpack `5.105.4`. Project: `bench/fixture-toolbox` (background, popup, content script with CSS, one shared module); `extkit` builds a copy migrated with `extkit migrate --from webextension-toolbox`. 5 cold samples each (outputs and caches deleted before every sample, plus one unmeasured warm-up run), wall time with CLI start-up.

| Tool | Cold build (fastest, range) | Zip |
| :--- | :---: | :---: |
| webextension-toolbox `build chrome` | `851 ms` (`851-1,031`) | `4,389 B` (with source maps) |
| webextension-toolbox, `-d false` (no source maps) | `918 ms` (`918-1,577`, one outlier) | `1,996 B` |
| **`extkit build`** | **`72 ms`** (`72-83`) | n/a |
| **`extkit pack`** (build + zip) | **`68 ms`** (`68-81`) | **`2,306 B`** |

`webextension-toolbox build` always writes a zip as well, so the fair comparison is with `extkit pack`: **`12.5×` faster** on the fastest samples. Over three runs on the same day the ratio was between `11×` and `14×`, with or without source maps; the toolbox takes about the same time either way. The toolbox's zip without source maps is slightly smaller than `extkit`'s.

Two things found while setting it up:

- **A fresh install of the toolbox's latest release does not build.** With webpack `5.114.2` (the latest) it stops with `ValidationError: Invalid options object. Progress Plugin has been initialized using an options object that does not match the API schema`: its progress bar (`webpackbar` 6) passes `name` and `color`, which webpack now rejects. webpack `5.105.4` builds, so the fixture pins it with an `overrides` entry. The toolbox's own `package.json` allows any webpack `^5.90.0`.
- **A migration bug, fixed.** `extkit migrate --from webextension-toolbox` writes the content script as `entrypoints/index.content.js`. `extkit` named a top-level `index.content.*` file after its folder, which is `.`, so the output was `content-scripts/..js`. It still worked but the name was wrong. It is now `content-scripts/index.js` (`test/content-script-names.test.ts`).

This is a small project, so tool start-up is most of the time. The weekly CI run (`bench/ci.ts`) repeats it and fails if `extkit pack` is less than 1.5x faster than the toolbox.

### Correction: the old WXT fixture's content script never ran under `extkit`

The WXT fixture's content script was a plain object (`export default { matches, main() {} }`). WXT calls `main()` on that form; `extkit` does not (it needs `defineContentScript`), so every earlier `extkit` number on this fixture measured a build whose content script did nothing. The fixture now uses `defineContentScript` from `#imports`, which both tools support, and a test (`test/bench-runtime.test.ts`) keeps it that way. This is why `extkit` on the WXT fixture is slower than in the earlier runs (`58 ms` best cold build, not `54 ms`; zip `2,325 B`, not `1,397 B`): it now bundles and runs what WXT always did. Marking the `browser` proxy as pure (`/* @__PURE__ */`, so a script that never uses `browser` no longer carries it) then took the tiny content script from `3.7` to `2.5 KB`. The Plasmo fixture was not affected, and the other numbers above are from after the fix.

### Runtime cost in Chrome (`bun run bench:runtime`)

Build time is not what a user feels. This run loads each tool's built extension in real Chrome `159.0.8154.113` (headless, over the DevTools Protocol, a fresh profile per sample, 12 samples per row after 1 warm-up round, candidates sampled round-robin, medians). Content script and host patterns are rewritten to `http://localhost/*` in a copy of each build, the same for all. "Ran" counts runs where the content script got its own execution context in the page; "ui" counts runs where the React panel also rendered, so a script that silently did not run cannot pass. The baseline loads the same page with no extension.

Two kinds of fixture: the small ones (a `console.log` and a badge) and a realistic one, a React panel with a searchable 300-row list and about `220 KB` of script, with identical source built by each tool (`bench/fixture-ui` for `extkit` and WXT, `bench/fixture-plasmo-ui` for Plasmo and `extkit`).

| Extension | Ran | Page load | Δ vs. none | Main thread | Δ vs. none | Script time | Popup load | Popup FCP | Service worker wake | Content script size |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| no extension | - | `10.2 ms` | - | `12.7 ms` | - | `0.1 ms` | - | - | - | - |
| `extkit` (WXT fixture) | 12/12 | `16.3 ms` | `+6.2` | `14.4 ms` | `+1.7` | `0.7 ms` | `13.7 ms` | `28 ms` | `4.9 ms` | `2.5 KB` |
| WXT | 12/12 | `16.7 ms` | `+6.5` | `15.5 ms` | `+2.7` | `1.5 ms` | `13.9 ms` | `30 ms` | `5.5 ms` | `3.4 KB` |
| `extkit` (Plasmo fixture) | 12/12 | `15.5 ms` | `+5.4` | `14.6 ms` | `+1.9` | `0.6 ms` | `14.7 ms` | `44 ms` | `4.7 ms` | `0.4 KB` |
| Plasmo | 12/12 | `15.7 ms` | `+5.5` | `15.4 ms` | `+2.7` | `0.9 ms` | `22.7 ms` | `44 ms` | `5.2 ms` | `2.6 KB` |
| `extkit` (React panel) | 12/12 (ui 12) | `43.8 ms` | `+33.6` | `57.5 ms` | `+44.8` | `23.8 ms` | `17.5 ms` | `28 ms` | `4.9 ms` | `222.7 KB` |
| WXT (React panel) | 12/12 (ui 12) | `43.4 ms` | `+33.3` | `57.4 ms` | `+44.6` | `23.5 ms` | `16.6 ms` | `24 ms` | `4.6 ms` | `218.3 KB` |
| `extkit` (Plasmo React panel) | 12/12 (ui 12) | `40.7 ms` | `+30.5` | `52.7 ms` | `+40.0` | `22.3 ms` | `13.4 ms` | `42 ms` | `4.7 ms` | `220.4 KB` |
| Plasmo (React panel) | 12/12 (ui 12) | `39.2 ms` | `+29.1` | `52.1 ms` | `+39.4` | `20.2 ms` | `21.4 ms` | `40 ms` | `4.7 ms` | `222.0 KB` |

**How to read it.**
- **The runtime is not where `extkit` wins.** With the same React panel, `extkit` and WXT are equal on page load (`43.8` vs `43.4 ms`), main thread (`57.5` vs `57.4 ms`) and script time (`23.8` vs `23.5 ms`). A React content script costs about `30 ms` of page load whichever tool built it; the framework's share is the same for all.
- **Plasmo's React panel was the fastest here, by a small margin that we investigated and could not pin on one cause.** Over 20 rounds with the sampling order rotated, Plasmo's build was about `3.5 ms` faster on page load and `5 ms` lower on main thread than `extkit`'s build of the same project, with `20.1` vs `22.9 ms` of script time (the final 12-round table above shows the same direction: `20.2` vs `22.3 ms` on the Plasmo project). What the checks showed:
  - It is the JavaScript, not the packaging. Putting Plasmo's `panel.js` into the `extkit` build of the same project (same manifest, CSS and wrapper) cut script time from `23.2` to `20.6 ms` and main thread from `57.0` to `52.8 ms`.
  - It is not run order, not the content script wrapper (the `extkit` build of the Plasmo project has none), and not size (`220` vs `222 KB`). Syntax differs a little (Plasmo's output has no `?.` or `??`; `extkit` keeps them), which would not make `extkit` slower.
  - Minification matters, but `extkit` already does it fully: rebundling the same entry with identifier mangling off gives `470 KB` and about `27 ms` of script time, and with no minification `633 KB` and `27 ms`. Our default matches the best of those.
  - A CPU profile of the extension's own functions (8 runs each) put `extkit` at `13.7 ms` and Plasmo at `12.6 ms`, both mostly React and module start-up. The `~1 ms` difference is spread over many functions, so there is no single hot spot to fix. Treat the gap as small and real, about a tenth of this script's cost.
  - **It is not Bun.** The same React panel entry bundled by other tools and dropped into the `extkit` build of the Plasmo project (25 rounds, a quieter machine than the table above, baseline `7.1 ms`): script time `11.1 ms` for Plasmo (Parcel), `12.5` for Bun (what `extkit` uses), `12.6` for Rolldown, `15.7` for esbuild; page load added `+17.9`, `+19.2`, `+20.1`, `+21.5 ms`. Bun is level with Rolldown and ahead of esbuild (also with esbuild lowering to `es2017`, so syntax lowering is not the cause either). Parcel's `~1.5 ms` (about `12%` of the script) is specific to Parcel's output. Tools needed explicit automatic-JSX settings to render the panel at all (Rolldown left raw JSX without it), which the fixture's tsconfig already gives Bun.
  - **Absolute numbers depend on the machine's load.** The same builds measured `+19 ms` of page load on a quiet machine and `+30 ms` on a busier one, so compare rows within one run, not across runs.
- **Small fixtures:** page load moved by several ms between identical runs here (the baseline itself ranged `10.2` to `12.7 ms` across runs), so the small-fixture differences are noise. Content script size is the clear difference: `extkit` on the Plasmo project ships `0.4 KB` against `2.6 KB` for Plasmo (Plasmo adds its own wrapper); on the WXT fixture it is `2.5` vs `3.4 KB`.
- **Popup:** the Plasmo popup loads about `6-8 ms` slower than the others. Popup first paint is reported in `4 ms` steps by headless Chrome, so smaller differences are not real.
- **Service worker wake:** `4.5-5.5 ms` for all; no difference.

```bash
bun run build:cli && bun run bench:all   # builds the outputs this reads
cd bench/fixture-ui && bun install && bunx wxt build && cd ../.. && bun run build:cli && bun run src/cli.ts build bench/fixture-ui
cd bench/fixture-plasmo-ui && bun install && node node_modules/plasmo/bin/index.mjs build && cd ../.. && bun run src/cli.ts build bench/fixture-plasmo-ui
RUNTIME_ITERATIONS=12 RUNTIME_WARMUP=1 bun run bench:runtime
```

### Runtime cost in Firefox (`bun run bench:runtime:firefox`)

The same fixtures, loaded in Firefox `162.0.2` (headless, the managed build from `extkit install-browser firefox`, over WebDriver BiDi, a fresh profile per sample, 12 samples per row after 1 warm-up round, order rotated each round, medians). Each tool's own Firefox MV3 build is used (`wxt build -b firefox --mv3`, `plasmo build --target=firefox-mv3`, `extkit build -b firefox`). Firefox has no equivalent of Chrome's CPU metrics over BiDi and an MV3 event page cannot be stopped from outside, so there is no main-thread or service worker wake column; "UI visible at" is how long after navigation start the content script's UI (the React panel, Plasmo's badge, or a marker attribute) is in the DOM, recorded by a `MutationObserver` installed before the page. The popup is loaded in an iframe of the local page, because BiDi cannot navigate to a `moz-extension://` URL; that time is creation to `load`.

| Extension | Ran | Page load | Δ vs. none | LCP | UI visible at | Popup load (iframe) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| no extension | - | `65.0 ms` | - | `67.5 ms` | - | - |
| `extkit` (WXT fixture) | 12/12 | `69.5 ms` | `+4.5` | `74.0 ms` | `72.0 ms` | `5.0 ms` |
| WXT | 12/12 | `68.5 ms` | `+3.5` | `74.0 ms` | `73.5 ms` | `5.0 ms` |
| `extkit` (Plasmo fixture) | 12/12 | `70.5 ms` | `+5.5` | `74.0 ms` | `72.0 ms` | `4.5 ms` |
| Plasmo | 12/12 | `68.5 ms` | `+3.5` | `72.5 ms` | `70.5 ms` | `13.5 ms` |
| `extkit` (React panel) | 12/12 (ui 12) | `68.0 ms` | `+3.0` | `75.0 ms` | `89.0 ms` | `5.5 ms` |
| WXT (React panel) | 12/12 (ui 12) | `68.5 ms` | `+3.5` | `72.5 ms` | `90.0 ms` | `4.0 ms` |
| `extkit` (Plasmo React panel) | 12/12 (ui 12) | `69.0 ms` | `+4.0` | `71.0 ms` | `89.0 ms` | `6.0 ms` |
| Plasmo (React panel) | 12/12 (ui 12) | `69.0 ms` | `+4.0` | `72.0 ms` | `89.5 ms` | `14.0 ms` |

**How to read it.** The tools are indistinguishable in Firefox on the page: page load differs by `±1 ms` among them (`+3.0` to `+5.5` over no extension), and the React panel shows up at `89-90 ms` for all four, about `17 ms` after the small scripts (`70-74 ms`). The one difference is the same as in Chrome: the Plasmo popup takes about `9 ms` longer to load (`13.5-14` vs `4-6 ms`). Firefox timer values are in whole milliseconds, so differences under about `2 ms` are not meaningful.

The small `bench/fixture` content script gained one line (`document.documentElement.dataset.xbRan = "1"`) so Firefox can tell it ran. The Chrome table above was measured before that line; a rerun of its two small-fixture rows afterwards (quieter machine, baseline `7.6 ms`) gave `extkit` `+1.8 ms` page load and `0.6 ms` of script time, WXT `+3.6 ms` and `1.0 ms`, content script `2.5` vs `3.4 KB`: the same ordering.

### Safari: no usable numbers

`bun run bench:runtime:safari` is a guided, semi-manual run (Safari cannot load an extension from outside, so you tick one extension at a time while a page reloads itself and reports its timings). Two runs in opposite order gave opposite rankings: the first stage was always fast (`10-13 ms` page load) and a later one always slow (`200-300 ms`), with the extension, or none, making no difference. The slowdown comes from the session, not the tool, so no Safari timing is published. Use the script to check that an extension injects in Safari; use Chrome and Firefox for timings.

```bash
bun run bench:runtime:firefox        # builds every fixture for Firefox first; --no-build reuses outputs
```

### A finding from this run: probing for optional packages was costing ~220 ms

The first run of the table above showed `extkit` at `323-980 ms` on the migrated projects, 5-10× slower than on the WXT fixture. The cause was not the build: those project copies had no `node_modules`, and under Bun, resolving a package that is not installed (the build probes for Vue, Svelte, Tailwind, lightningcss, ...) makes the runtime consult the registry, about `220 ms` per build, and could fetch packages the project never asked for. Probes now check `node_modules` (up the directory tree) first. A project with no `node_modules` builds in `16 ms` instead of `250 ms`; the migrated rows above are from after the fix.

Reproduce with:
```bash
bun run build:cli
BENCH_ITERATIONS=5 bun run bench:all --install
BENCH_ITERATIONS=5 bun run bench:frameworks --install
```

---

**Date:** 2026-11-30  
**Environment:** Windows x64, Bun `1.4.6`, WXT `0.21.5`  
**Fixture:** `extkitjs/bench/fixture` (`background.ts`, `popup/index.html` + `main.ts`, `content/index.ts` + `style.css`, `src/shared.ts`)  
**Method:** 3 iterations per command via subprocess (`Bun.spawn`), including CLI startup.

| Metric | WXT `0.21.5` | `extkit` `1.0.0` | Speedup / Difference |
| :--- | :---: | :---: | :---: |
| **Cold Subprocess Build (`build`)** | `2,258.23 ms` (`1,732.73-2,846.05`) | **`101.11 ms`** (`86.39-192.72`) | **`22.33×` faster** (`17.12×` internal: `820 ms` → `47.91 ms`) |
| **Cold Subprocess Package (`zip` / `pack`)** | `1,894.64 ms` (`1,519.82-3,199.79`) | **`164.70 ms`** (`145.28-261.78`) | **`11.50×` faster** |
| **Output ZIP Size** | `3,003 B` | **`1,710 B`** | **`43.1%` smaller** |
| **Installed Packages** | `127` | **`3`** | **`42×` fewer packages** |

Reproduce with:
```bash
bun run build:cli && bun run bench/wxt-vs-extkit.bench.ts
```

---

## Heavy project: how the gap changes with size (`bun run bench:heavy`)

The tables above use small projects (5-240 KB of output), where most of a build is fixed cost: starting the tool, loading its modules, reading config. `bench/fixture-heavy` is the other end: popup and options pages that bundle React, recharts, react-router, react-query, date-fns, lodash-es and zod, plus 150 small components (about 1.1 MB of output). WXT and `extkit` build the same source. `generate.ts` writes the components into `src/` (git-ignored) before each run.

Cold builds, median of 5 after 1 warm-up, caches removed before every run (2026-12-24, macOS arm64, 10 cores, Bun 1.5.1, Node 26). The table is one run; the ranges say how much four runs varied:

| Build | Median | Range over 4 runs | Output | JS gzipped | vs `extkit` |
| :--- | ---: | ---: | ---: | ---: | ---: |
| WXT on Node | 836 ms | 836-947 ms | 1126 KB | 314 KB | 1.92x |
| WXT on Bun (`bun --bun`) | 607 ms | 607-806 ms | 1126 KB | 314 KB | 1.40x |
| `extkit` | 434 ms | 424-472 ms | 1173 KB | 334 KB | 1.00x |
| `extkit` with `minifier: "oxc"` | 701 ms | 631-701 ms | 1107 KB | 313 KB | 1.61x |

**How to read it.**
- **The gap shrinks as the project grows.** On the small fixture the same comparison is about `632 / 339 / 88 ms` (WXT on Node / WXT on Bun / `extkit`), about 7x. Here it is about 2x. Bundling a large dependency graph takes real time in every tool, and that part does not depend on startup cost.
- **Bun helps WXT less as work grows.** Running WXT itself on Bun saved about 46% on the small fixture and about 25-30% here in most runs (one run saved less because of a slow outlier). Bun's edge is mostly startup and module loading.
- **`extkit` is still the fastest** with its default settings, about 1.9x faster than WXT on Node and 1.4x faster than WXT on Bun, so the lead is not only the runtime.
- **The 4% larger output is Bun's minifier, not missing work.** `extkit` ships 1173 KB (334 KB of JavaScript gzipped) against WXT's 1126 KB (314 KB). Vite 8 minifies with Oxc, which writes smaller code than Bun's minifier (tracked upstream in [oven-sh/bun#49559](https://github.com/oven-sh/bun/issues/49559); the same effect is measured in [Benchmarks](/guide/benchmarks)). There is no `NODE_ENV` code or comment left over on either side. With [`minifier: "oxc"`](/guide/essentials/configuration#smaller-output-with-the-oxc-minifier) `extkit` outputs 1107 KB, smaller than WXT, and the gzipped JavaScript is level (313 vs 314 KB). The price is about 200-250 ms of build time, which still leaves it about as fast as WXT on Bun and faster than WXT on Node.
- One machine, five rounds per row. Compare rows within one run, not across runs or machines. Build time only; runtime cost in the browser is covered by the sections above. `--bun` is not how WXT is normally run, and its output was not compared with the Node run beyond size.

Reproduce with:
```bash
cd bench/fixture-heavy && bun install && cd ../..
bun run build:cli && bun run bench:heavy
```

### Rebuild after an edit (`bun run bench:rebuild`)

Cold builds are what CI pays; what a developer feels all day is the time from saving a file to the rebuilt extension. `bench/rebuild.bench.ts` starts `extkit dev` with no browser on a copy of the heavy fixture, saves one of the 150 small components 10 times (after 2 warm-up saves) and times each save until `extkit dev` prints the rebuild line (2026-12-24, same machine as above, two runs):

| | First build | Save to rebuilt line | The rebuild itself |
| :--- | ---: | ---: | ---: |
| `extkit dev`, 1.1 MB output | 317-333 ms | median 245-247 ms (range 241-265) | median 171-173 ms |

About 75 ms of the 245 is between the save and the start of the rebuild (file watching and batching); the other 170 ms is the rebuild. **WXT is not compared:** started without a browser (`webExt.disabled`), its dev mode did not rebuild on saves within 8 seconds in this project, so there was no like-for-like number to report. A fair comparison needs both tools driving a real browser, which this script does not do. The time until the browser shows the change also includes the extension reload, which is not measured here.

Reproduce with:
```bash
cd bench/fixture-heavy && bun install && cd ../..
bun run build:cli && bun run bench:rebuild
```

A second fixture, `bench/fixture-svelte`, is a Svelte 5 popup of about 3 MB (150 components, shiki with 15 languages, zod). On an M-series Mac: first build about 320 ms, a saved component rebuilds in a median 13 ms (35 ms from save to the rebuilt line), the popup's own component in 20 ms (53 ms), the background script in 24 ms (56 ms). Run it with `cd bench/fixture-svelte && bun install && cd ../.. && bun run bench:rebuild:svelte`. It is not part of the scheduled run or its gates.

### Saving a content script in a real Chrome (`bun run bench:content-save`)

Same small project for `extkit dev` and `wxt` (a background script, an options page with typed text, a content script), loaded into a headless Chrome with an open page. Each save is timed until the open page runs the new content script, and it records whether the extension restarted (its service worker was replaced) and whether the open options page kept its state. 3 rounds of 5 saves, first save of each round dropped, Chrome 14x, macOS.

| | Page runs new code (median) | Extension restarted | Options page kept |
| :--- | ---: | ---: | ---: |
| `extkit dev` | 45 ms | 0/14 | 14/14 |
| `wxt` | 72-127 ms (two runs) | 0/14 | 14/14 |

Both register content scripts at run time, so neither restarts the extension. Numbers vary with the machine; run it yourself with `bun run bench:content-save` (`CONTENT_SAVE_ONLY=wxt` for one candidate). WXT must be installed in `bench/fixture`.

---

## Real-World WXT Repositories (1-by-1 Cold `build`)

| Repository | `wxt build` | `extkit build` | Speedup / Notes |
| :--- | :---: | :---: | :--- |
| `setube/github-chinese` | `12,173 ms` | **`468 ms`** | **26.01× faster** |
| `SapphoSys/tailname` | `7,906 ms` | **`305 ms`** (`164ms` build, 10 files) | **25.92× faster** (Tailwind v3 + auto-icons) |
| `kalinplus/auto-filler` | `8,270 ms` | **`595 ms`** (`436.87ms` build, 22 files) | **13.90× faster** |
| `superfill-ai/superfill.ai` | `15,281 ms` | **`3,330 ms`** (`3147ms` build, 29 files) | **4.59× faster** |
| `UnarchiveTech/1Click-TempMailandAutofillForm` | `4,476 ms` (median of 5, 2026-12-22, macOS arm64) | **`1,665 ms`** (129 files; output `+26%` raw, `+5%` gzipped) | **~2.7× faster** (Svelte 5 + Tailwind v4; the older `155 s` / `38.41 s` run was another machine). With `minifier: "oxc"`: JS `-3.2%` raw, gzipped total `1,385,274 B` vs WXT `1,384,052 B`, build `2.1-2.3 s` |
| `Salah-XD/archify` | `9,344 ms` | **`2,815 ms`** (14 files w/ Tailwind v4) | **3.32× faster** |
| `longhaiqwe/oh-my-x` | Failed (`7,336 ms`) | **`2,644.8 ms`** (38 files) | **Pass** (Vue 3 TS + Tailwind v4 zero-config) |
| `westpoint-io/mimik` (`apps/extension`) | Failed (`7,478 ms`) | **`4,347 ms`** (75 files) | **Pass** (monorepo fallback + binary `?inline`) |

## Real Plasmo (Parcel) vs. `extkit` - Same Untouched Project

**Measured:** 2026-12-02 · Plasmo `0.90.5` (Parcel 2) · Bun `1.4.6` · Node `26.12.1`  
**Fixture:** `bench/fixture-plasmo` - stock Plasmo layout (`popup.tsx` React, `contents/bench.ts` + `bench.css`, `background.ts`, `assets/icon.png`, `package.json#manifest`). Nothing extkit-specific: both CLIs run over the same files.  
**Method:** 3 cold iterations (`.plasmo` + `build` + `dist` deleted before each) plus 1 warm pass over the outputs just written, repeated across 2 full runs. Wall time is subprocess time and **includes Node/Bun CLI startup**. Internal time is the tool's own `Finished in …` / `complete in …` line.

| Metric | Plasmo `0.90.5` | `extkit` `1.0.0` | Difference |
| :--- | :---: | :---: | :---: |
| **Cold build** (wall, 6 samples) | `5,249-6,524 ms` (internal `2,924-3,938 ms`) | **`144-174 ms`** (internal `65.5-69.9 ms`) | **`30-45×` faster**, `~37×` on averages |
| **Warm build** (outputs + Parcel cache kept) | `4,460 ms` | **`157 ms`** | **`28.5×` faster** |
| **Package/zip** (3 samples, warm) | `2,273-3,446 ms` | **`611-980 ms`** | **`3.2-3.7×` faster** |
| **Zip size** | `54,026 B` | **`52,599 B`** | `97.4%` of Plasmo |
| **Installed `node_modules` packages** | 445 | **3** | **`148×` fewer** |

Caveats worth stating in the README:

* **Quote ranges, not one run.** The first-ever run on a cold OS file cache measured `9,540 ms` wall / `6,880 ms` internal for Plasmo and `515 ms` for `extkit` (only `18.5×`); the same commands settle at `5.2-6.5 s` / `144-174 ms` once the page cache is warm. A single sample can understate the gap by 2×.
* Plasmo's wall clock is dominated by CLI boot: `plasmo package` reports `~208 ms` of internal work but takes `~2.3-3.5 s` wall, so most of that `3.2-3.7×` is startup, not archiving.
* Output parity is now exact for icons: `extkit` emits `16/32/48/64/128`, the same set as Plasmo. Chunk splitting still differs.

Reproduce with:
```bash
cd extkit/bench/fixture-plasmo && bun install   # once, ~514 packages
cd ../.. && bun run bench:plasmo                # this section only
bun run bench:all                               # WXT, Extension.js, Plasmo, extkit side by side
```

## Plasmo Examples (`PlasmoHQ/examples`, Zero-Move Compat + `extkit migrate`)

| Example | `extkit build` (Zero-Move) | `extkit migrate --dry-run` |
| :--- | :---: | :--- |
| `with-popup` | **`1,710 ms`** (`510.89ms` build, 11 files) | 3 actions (`extkit.config.ts`, `entrypoints/popup.tsx`, `public/icon.png`) |
| `with-content-scripts-ui` | **`760 ms`** (`607.9ms` build, 13 files) | 10 actions (7 content/CSUI scripts + `.woff2` + icon) |
| `with-storage` | **`258 ms`** (`121.31ms` build, 14 files) | 5 actions (`background.ts`, `options.tsx`, `popup.tsx`, `icon.png`) |

## Distribution (`build:cli` JS Bundle vs. `bun build --compile`)

* **JS Bundle (`bun run build:cli` → `dist/cli.js`)**: the CLI is split into chunks. The entry file `dist/cli.js` is **33.9 KB**; all 27 JavaScript files of the CLI together are **838.5 KB** (without source maps). Earlier numbers (`172.12 KB`, `17 ms`, `chrome-mv3-basic` in `806-950 ms`, `Salah-XD/archify` passing) were measured on a single-file bundle and were not re-run after the split.
* **Compiled EXE (`--compile --external oxc-parser`)**: **140.8 MB** (re-measured 2026-12-24 with Bun `1.5.1-canary.1`; it was `153.11 MB` earlier). The earlier run failed `Salah-XD/archify` (`wxt/browser` resolution from `B:\~BUN\root\`); that was not re-run. **Not recommended.**
