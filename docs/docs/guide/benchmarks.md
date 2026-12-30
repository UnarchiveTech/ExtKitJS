# Benchmarks (WXT / Plasmo vs. `extkit`)

Measured on Windows x64 with **Bun `1.4.6`** (Node `26.12.1` for Plasmo). See `extkit/bench/BENCHMARK.md` for the full methodology and raw samples.

## 1. Standard Multi-Entrypoint Extension (`bench/wxt-vs-extkit.bench.ts`)

Fixture: `background.ts`, `popup/index.html` + `main.ts`, `content/index.ts` + `style.css`, `src/shared.ts` (3 subprocess iterations via `Bun.spawn`, including CLI startup).

| Metric | WXT `0.21.5` | `extkit` `1.0.0` | Speedup / Difference |
| :--- | :---: | :---: | :---: |
| **Cold Subprocess Build (`build`)** | `2,258.23 ms` (`1,732.73-2,846.05`) | **`101.11 ms`** (`86.39-192.72`) | **`22.33×` faster** |
| **Cold Subprocess Package (`zip` / `pack`)** | `1,894.64 ms` (`1,519.82-3,199.79`) | **`164.70 ms`** (`145.28-261.78`) | **`11.50×` faster** |
| **Output ZIP Size** | `3,003 B` | **`1,710 B`** | **`43.1%` smaller** |
| **Installed Packages** | `127` | **`3`** | **`42×` fewer** |

Reproduce with:

```bash
cd extkit && bun run build:cli && bun run bench/wxt-vs-extkit.bench.ts
```

## 2. Real Plasmo (Parcel) vs. `extkit` - Same Untouched Project (`bench/plasmo-vs-extkit.bench.ts`)

Fixture: `bench/fixture-plasmo` - stock Plasmo layout (`popup.tsx` React, `contents/bench.ts` + `bench.css`, `background.ts`, `assets/icon.png`, `package.json#manifest`). Nothing `extkit`-specific: both CLIs run over the same files. 3 cold iterations (`.plasmo` + `build` + `dist` deleted before each) plus 1 warm pass.

| Metric | Plasmo `0.90.5` | `extkit` `1.0.0` | Difference |
| :--- | :---: | :---: | :---: |
| **Cold build** (wall, 6 samples) | `5,249-6,524 ms` (internal `2,924-3,938 ms`) | **`144-174 ms`** (internal `65.5-69.9 ms`) | **`30-45×` faster**, `~37×` on averages |
| **Warm build** (outputs + Parcel cache kept) | `4,460 ms` | **`157 ms`** | **`28.5×` faster** |
| **Package / zip** (3 samples) | `2,273-3,446 ms` | **`611-980 ms`** | **`3.2-3.7×` faster** |
| **Zip size** | `54,026 B` | **`52,599 B`** | `97.4%` of Plasmo |
| **Installed `node_modules` packages** | `445` | **`3`** | **`148×` fewer** |

Caveats:

- **Quote ranges, not one run.** The first-ever run on a cold OS file cache measured `9,540 ms` wall / `6,880 ms` internal for Plasmo and `515 ms` for `extkit` (only `18.5×`); the same commands settle at `5.2-6.5 s` / `144-174 ms` once the page cache is warm.
- Plasmo's wall clock is dominated by CLI boot: `plasmo package` reports `~208 ms` of internal work but takes `~2.3-3.5 s` wall.
- Output parity is exact for icons (`16/32/48/64/128` in both). Chunk splitting still differs.

Reproduce with:

```bash
cd extkit/bench/fixture-plasmo && bun install   # once, ~514 packages
cd ../.. && bun run bench:plasmo                # this section only
bun run bench:all                               # WXT, Extension.js, Plasmo, extkit side by side
```

## 3. Production Svelte 5 + Tailwind v4 Extension (`UnarchiveTech/1Click-TempMailandAutofillForm`)

Measured 2026-12-22 on macOS arm64 (Bun `1.5.1-canary.1`, WXT with Vite 8 / Rolldown), 5 cold builds each, alternating, wall time with CLI start-up, on a machine that was not idle. The project is built by WXT, migrated with `extkit migrate --from wxt`, and built again from the same `node_modules`.

| Tool | Build time (median, range) | Output (Chrome MV3) |
| :--- | :---: | :--- |
| **WXT** | `4,476 ms` (`2,451-6,019`) | `3.90 MB`, 161 files |
| **`extkit`** | **`1,665 ms`** (`1,656-3,724`) | `4.94 MB`, 129 files |

About `2.7×` faster to build. The output is larger, not smaller:

| | WXT | `extkit` |
| :--- | ---: | ---: |
| JS + CSS + HTML, gzipped | `1,384,052 B` | `1,457,366 B` (`+5%`) |
| JavaScript one page loads (popup) | `987,700 B` in 45 files | `1,079,857 B` in 4 files (`+9%`) |
| `background.js` | `505,841 B` | `549,124 B` (`+8.6%`) |
| `content-runtime.js` | `223,762 B` | `229,038 B` (`+2.4%`) |

About `727 KB` of the extra raw JavaScript is the project's own Vite plugin that packs its translation files, which `extkit migrate` does not carry over (it warns that the custom `vite()` hook was not copied). The rest, about `10%`, is Bun's minifier writing larger code than Rolldown's (see [oven-sh/bun#49559](https://github.com/oven-sh/bun/issues/49559)); per package, Bun's output was `0.4%` to `6.9%` larger. With [`minifier: "oxc"`](/guide/essentials/configuration#smaller-output-with-the-oxc-minifier) the JavaScript is `3.2%` smaller (`4,726,631` to `4,576,312 B`) and the gzipped total (JS, CSS and HTML) is `1,385,274 B` against WXT's `1,384,052 B`, for about `0.4 s` more build time (`2.1-2.3 s` instead of `1.65-1.85 s`). Bun's minifier is less aggressive than Rolldown's, as in the runtime benchmarks below. The pages load 4 files instead of 45. Sizes only were compared; both builds were not loaded in a browser side by side. An earlier run of this project (`155 s` for WXT, `38.41 s` for `extkit`, about `4×`) was measured on another machine and is replaced by these numbers.

## 4. Real-World WXT Repositories (1-by-1 Cold `build`)

| Repository | `wxt build` | `extkit build` | Speedup / Notes |
| :--- | :---: | :---: | :--- |
| `setube/github-chinese` | 12,173 ms | **468 ms** | **26.01× faster** |
| `SapphoSys/tailname` | 7,906 ms | **305 ms** | **25.92× faster** |
| `kalinplus/auto-filler` | 8,270 ms | **595 ms** | **13.90× faster** |
| `superfill-ai/superfill.ai` | 15,281 ms | **3,330 ms** | **4.59× faster** |
| `Salah-XD/archify` | 9,344 ms | **2,815 ms** | **3.32× faster** (Tailwind v4) |
| `longhaiqwe/oh-my-x` | Failed (7,336 ms) | **2,644.8 ms** | **Pass** (Vue 3 TS + Tailwind v4) |
| `westpoint-io/mimik` | Failed (7,478 ms) | **4,347 ms** | **Pass** (monorepo + `?inline`) |

## 5. Plasmo Compatibility (`PlasmoHQ/examples`) & CLI Distribution

- **Zero-Move Plasmo Compat & `extkit migrate`**: Verified on `with-popup` (`510.89 ms` build), `with-content-scripts-ui` (`607.9 ms` build, 7 CSUIs), and `with-storage` (`121.31 ms` build, `@plasmohq/storage/hook` → `extkitjs/react`).
- **CLI Distribution (`bun run build:cli`)**: Emits a split Bun-targeted JS bundle: the entry `dist/cli.js` is **33.9 KB** and all 27 JavaScript files together are **838.5 KB**. This avoids the **140.8 MB** `--compile` binary and the `B:\~BUN\root\` module resolution issues seen with it (sizes measured 2026-12-24).

> Note: the real-world repository figures in §3-§4 come from `wxt-scout` and are not reproducible offline; treat them as indicative.

## 6. Runtime cost in the browser (Chrome and Firefox)

Build time is not what a user feels, so the same fixtures are also loaded in a real browser (`bun run bench:runtime` for Chrome 159 over the DevTools Protocol, `bun run bench:runtime:firefox` for Firefox 162.0.2 over WebDriver BiDi; 12 or more runs per row, medians, a fresh profile per run, no-extension baseline). Besides the small fixtures there is a realistic one: a React panel with a searchable 300-row list and about `220 KB` of script, with identical source built by `extkit`, WXT and Plasmo. Full tables and method: `bench/BENCHMARK.md`.

| What the user feels | `extkit` | WXT | Plasmo |
| :--- | :---: | :---: | :---: |
| Chrome, React panel: page load added | `+33.6 ms` | `+33.3 ms` | `+29.1 ms` |
| Chrome, React panel: script time | `23.8 ms` | `23.5 ms` | `20.2 ms` |
| Firefox, React panel: UI visible at | `89 ms` | `90 ms` | `89.5 ms` |
| Content script size, small fixture (Chrome) | `2.5 KB` | `3.4 KB` | `2.6 KB` |
| Popup load, Firefox | `5.5 ms` | `4.0 ms` | `14.0 ms` |
| Service worker wake, Chrome | `4.9 ms` | `4.6 ms` | `4.7 ms` |

**What this says.** `extkit` does not make the extension itself faster in the browser: with the same React panel, `extkit` and WXT are equal in both browsers, and a React content script costs about `30 ms` of page load whichever tool built it. Plasmo's build of the panel ran about `3 ms` faster in Chrome (`20.2` vs `23.8 ms` of script time); we investigated: the same panel bundled by Bun (`extkit`), Rolldown and esbuild lands level with Bun (esbuild is slower), so the small lead is specific to Parcel's output, not a Bun gap. The Plasmo popup loaded about `9 ms` slower in both browsers. The speed advantage of `extkit` is in the build, not in the shipped code. These are small fixtures on one machine, so treat differences under about `2 ms` as noise.

## 7. webextension-toolbox (webpack) vs `extkit` (`bun run bench:toolbox --install`, 2026-12-24)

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

This is a small project, so tool start-up is most of the time. The weekly CI run repeats it and fails if `extkit pack` is less than 1.5× faster (below).

## Weekly runs on CI

The numbers above were measured on one machine. A GitHub Actions workflow (`.github/workflows/benchmarks.yml`) repeats the measurements every Monday and on demand, on a fresh runner each time:

- every comparison above (WXT, Extension.js, Plasmo, CRXJS, vite-plugin-web-extension, Bedframe, webextension-toolbox) plus the 43 [case studies](/guide/case-studies), with the median of 5 cold builds;
- it **fails** if extkit is less than 1.5× faster than any of those tools in the same run, if a migrated project no longer builds, or if its permissions or content-script matches change;
- each run is added to the `bench-results` branch: `results/<date>-<commit>.json` (raw numbers, tool versions, runner CPU), `HISTORY.md` (one line per run) and `latest.md`.

Runners differ from week to week, so compare the ratios in `HISTORY.md`, not the milliseconds. The tools under test install other people's packages, so that job has a read-only token; a second job, using the default branch's scripts, checks the result file and is the only one allowed to write.

To run it yourself: `bun run build:cli && bun run bench:ci` (installs the competitors into temporary folders; takes a few minutes).
