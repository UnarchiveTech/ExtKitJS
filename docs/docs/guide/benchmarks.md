# Benchmarks (WXT / Plasmo vs. `extkit`)

Measured on Windows x64 with **Bun `1.4.6`** (Node `26.12.1` for Plasmo). See `extkit/bench/BENCHMARK.md` for the full methodology and raw samples.

## 1. Standard Multi-Entrypoint Extension (`bench/wxt-vs-extkit.bench.ts`)

Fixture: `background.ts`, `popup/index.html` + `main.ts`, `content/index.ts` + `style.css`, `src/shared.ts` (3 subprocess iterations via `Bun.spawn`, including CLI startup).

| Metric | WXT `0.21.5` | `extkit` `1.0.0` | Speedup / Difference |
| :--- | :---: | :---: | :---: |
| **Cold Subprocess Build (`build`)** | `2,258.23 ms` (`1,732.73–2,846.05`) | **`101.11 ms`** (`86.39–192.72`) | **`22.33×` faster** |
| **Cold Subprocess Package (`zip` / `pack`)** | `1,894.64 ms` (`1,519.82–3,199.79`) | **`164.70 ms`** (`145.28–261.78`) | **`11.50×` faster** |
| **Output ZIP Size** | `3,003 B` | **`1,710 B`** | **`43.1%` smaller** |
| **Installed Packages** | `127` | **`3`** | **`42×` fewer** |

Reproduce with:

```bash
cd extkit && bun run build:cli && bun run bench/wxt-vs-extkit.bench.ts
```

## 2. Real Plasmo (Parcel) vs. `extkit` — Same Untouched Project (`bench/plasmo-vs-extkit.bench.ts`)

Fixture: `bench/fixture-plasmo` — stock Plasmo layout (`popup.tsx` React, `contents/bench.ts` + `bench.css`, `background.ts`, `assets/icon.png`, `package.json#manifest`). Nothing `extkit`-specific: both CLIs run over the same files. 3 cold iterations (`.plasmo` + `build` + `dist` deleted before each) plus 1 warm pass.

| Metric | Plasmo `0.90.5` | `extkit` `1.0.0` | Difference |
| :--- | :---: | :---: | :---: |
| **Cold build** (wall, 6 samples) | `5,249–6,524 ms` (internal `2,924–3,938 ms`) | **`144–174 ms`** (internal `65.5–69.9 ms`) | **`30–45×` faster**, `~37×` on averages |
| **Warm build** (outputs + Parcel cache kept) | `4,460 ms` | **`157 ms`** | **`28.5×` faster** |
| **Package / zip** (3 samples) | `2,273–3,446 ms` | **`611–980 ms`** | **`3.2–3.7×` faster** |
| **Zip size** | `54,026 B` | **`52,599 B`** | `97.4%` of Plasmo |
| **Installed `node_modules` packages** | `445` | **`3`** | **`148×` fewer** |

Caveats:

- **Quote ranges, not one run.** The first-ever run on a cold OS file cache measured `9,540 ms` wall / `6,880 ms` internal for Plasmo and `515 ms` for `extkit` (only `18.5×`); the same commands settle at `5.2–6.5 s` / `144–174 ms` once the page cache is warm.
- Plasmo's wall clock is dominated by CLI boot: `plasmo package` reports `~208 ms` of internal work but takes `~2.3–3.5 s` wall.
- Output parity is exact for icons (`16/32/48/64/128` in both). Chunk splitting still differs.

Reproduce with:

```bash
cd extkit/bench/fixture-plasmo && bun install   # once, ~514 packages
cd ../.. && bun run bench:plasmo                # this section only
bun run bench:all                               # WXT, Extension.js, Plasmo, extkit side by side
```

## 3. Production Svelte 5 + Tailwind v4 Extension (`UnarchiveTech/1Click-TempMailandAutofillForm`)

| Tool | Build Time | Output | Speedup |
| :--- | :---: | :--- | :---: |
| **WXT `0.21.4` (Vite 8.3.4 / Rolldown)** | 155 s | `.output/chrome-mv3` | 1× |
| **`extkit` `1.0.0` (Bun `1.4.6`)** | **38.41 s** | `.output-extkitjs/chrome-mv3` (119 files) | **~4× faster** |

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
- **CLI Distribution (`bun run build:cli`)**: Emits a **172.12 KB** Bun-targeted JS bundle (`dist/cli.js`), avoiding the **153.11 MB** `--compile` binary bloat and `B:\~BUN\root\` module resolution issues.

> Note: the real-world repository figures in §3–§4 come from `wxt-scout` and are not reproducible offline; treat them as indicative.
