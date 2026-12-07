# WXT vs. `extkit` Benchmark Results

**Date:** 2026-11-30  
**Environment:** Windows x64, Bun `1.4.6`, WXT `0.21.5`  
**Fixture:** `extkitjs/bench/fixture` (`background.ts`, `popup/index.html` + `main.ts`, `content/index.ts` + `style.css`, `src/shared.ts`)  
**Method:** 3 iterations per command via subprocess (`Bun.spawn`), including CLI startup.

| Metric | WXT `0.21.5` | `extkit` `1.0.0` | Speedup / Difference |
| :--- | :---: | :---: | :---: |
| **Cold Subprocess Build (`build`)** | `2,258.23 ms` (`1,732.73–2,846.05`) | **`101.11 ms`** (`86.39–192.72`) | **`22.33×` faster** (`17.12×` internal: `820 ms` → `47.91 ms`) |
| **Cold Subprocess Package (`zip` / `pack`)** | `1,894.64 ms` (`1,519.82–3,199.79`) | **`164.70 ms`** (`145.28–261.78`) | **`11.50×` faster** |
| **Output ZIP Size** | `3,003 B` | **`1,710 B`** | **`43.1%` smaller** |
| **Installed Packages** | `127` | **`3`** | **`42×` fewer packages** |

Reproduce with:
```bash
bun run build:cli && bun run bench/wxt-vs-extkit.bench.ts
```

---

## Real-World WXT Repositories (1-by-1 Cold `build`)

| Repository | `wxt build` | `extkit build` | Speedup / Notes |
| :--- | :---: | :---: | :--- |
| `setube/github-chinese` | `12,173 ms` | **`468 ms`** | **26.01× faster** |
| `SapphoSys/tailname` | `7,906 ms` | **`305 ms`** (`164ms` build, 10 files) | **25.92× faster** (Tailwind v3 + auto-icons) |
| `kalinplus/auto-filler` | `8,270 ms` | **`595 ms`** (`436.87ms` build, 22 files) | **13.90× faster** |
| `superfill-ai/superfill.ai` | `15,281 ms` | **`3,330 ms`** (`3147ms` build, 29 files) | **4.59× faster** |
| `UnarchiveTech/1Click-TempMailandAutofillForm` | `155 s` | **`38.41 s`** (119 files) | **~4× faster** (Svelte 5 + Tailwind v4) |
| `Salah-XD/archify` | `9,344 ms` | **`2,815 ms`** (14 files w/ Tailwind v4) | **3.32× faster** |
| `longhaiqwe/oh-my-x` | Failed (`7,336 ms`) | **`2,644.8 ms`** (38 files) | **Pass** (Vue 3 TS + Tailwind v4 zero-config) |
| `westpoint-io/mimik` (`apps/extension`) | Failed (`7,478 ms`) | **`4,347 ms`** (75 files) | **Pass** (monorepo fallback + binary `?inline`) |

## Real Plasmo (Parcel) vs. `extkit` — Same Untouched Project

**Measured:** 2026-12-02 · Plasmo `0.90.5` (Parcel 2) · Bun `1.4.6` · Node `26.12.1`  
**Fixture:** `bench/fixture-plasmo` — stock Plasmo layout (`popup.tsx` React, `contents/bench.ts` + `bench.css`, `background.ts`, `assets/icon.png`, `package.json#manifest`). Nothing extkit-specific: both CLIs run over the same files.  
**Method:** 3 cold iterations (`.plasmo` + `build` + `dist` deleted before each) plus 1 warm pass over the outputs just written, repeated across 2 full runs. Wall time is subprocess time and **includes Node/Bun CLI startup**. Internal time is the tool's own `Finished in …` / `complete in …` line.

| Metric | Plasmo `0.90.5` | `extkit` `1.0.0` | Difference |
| :--- | :---: | :---: | :---: |
| **Cold build** (wall, 6 samples) | `5,249–6,524 ms` (internal `2,924–3,938 ms`) | **`144–174 ms`** (internal `65.5–69.9 ms`) | **`30–45×` faster**, `~37×` on averages |
| **Warm build** (outputs + Parcel cache kept) | `4,460 ms` | **`157 ms`** | **`28.5×` faster** |
| **Package/zip** (3 samples, warm) | `2,273–3,446 ms` | **`611–980 ms`** | **`3.2–3.7×` faster** |
| **Zip size** | `54,026 B` | **`52,599 B`** | `97.4%` of Plasmo |
| **Installed `node_modules` packages** | 445 | **3** | **`148×` fewer** |

Caveats worth stating in the README:

* **Quote ranges, not one run.** The first-ever run on a cold OS file cache measured `9,540 ms` wall / `6,880 ms` internal for Plasmo and `515 ms` for `extkit` (only `18.5×`); the same commands settle at `5.2–6.5 s` / `144–174 ms` once the page cache is warm. A single sample can understate the gap by 2×.
* Plasmo's wall clock is dominated by CLI boot: `plasmo package` reports `~208 ms` of internal work but takes `~2.3–3.5 s` wall, so most of that `3.2–3.7×` is startup, not archiving.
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

* **JS Bundle (`bun run build:cli` → `dist/cli.js`)**: **172.12 KB**, builds in `17 ms`, passes `chrome-mv3-basic` (`806–950 ms`) and `Salah-XD/archify`.
* **Compiled EXE (`--compile --external oxc-parser`)**: **153.11 MB**, fails `Salah-XD/archify` (`wxt/browser` resolution from `B:\~BUN\root\`). **Not recommended.**
