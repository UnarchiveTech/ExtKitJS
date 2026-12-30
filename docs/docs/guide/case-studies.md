# Migration Case Studies

43 real projects were built with their own tool, migrated with `extkit migrate`, and built again with extkit. Nothing was edited by hand between the two builds. This page shows what happened, including what broke.

**What was measured.** Five official WXT starters (`wxt/*`), five CRXJS playgrounds (`crxjs/*`), 24 of Plasmo's own examples (`plasmo/*`) and eight of Extension.js's example projects (`extensionjs/*`), vendored in `test/fixtures/migrations` with their licenses, plus one vite-plugin-web-extension template that does not build with its own tool (below). Each ran `bun install` for its own dependencies. Times are the median of 5 cold builds, wall time of the whole command including start-up, bundler only (`wxt build`, `vite build`, `plasmo build`, `extension build`, so no `tsc` on either side). macOS arm64, Bun 1.5.1, WXT 0.21.5, CRXJS plugin from npm (3.x), Plasmo 0.90.5, Extension.js 4.5.1, measured 2026-12-22.

| Project | Original tool | extkit | Faster by | Files (orig / extkit) | Size (orig / extkit) |
| --- | ---: | ---: | ---: | :---: | :---: |
| wxt/vanilla | 630 ms | 64 ms | 9.9× | 12 / 13 | 18 / 14 KB |
| wxt/react | 677 ms | 69 ms | 9.8× | 13 / 13 | 234 / 223 KB |
| wxt/vue | 714 ms | 133 ms | 5.4× | 12 / 13 | 79 / 81 KB |
| wxt/svelte | 761 ms | 91 ms | 8.3× | 12 / 13 | 51 / 78 KB |
| wxt/solid | 777 ms | 192 ms | 4.1× | 12 / 13 | 29 / 28 KB |
| crxjs/vanilla | 306 ms | 55 ms | 5.5× | 7 / 9 | 10 / 10 KB |
| crxjs/react | 729 ms | 77 ms | 9.4× | 11 / 11 | 233 / 441 KB |
| crxjs/vue | 615 ms | 138 ms | 4.5× | 10 / 11 | 77 / 149 KB |
| crxjs/svelte | 684 ms | 97 ms | 7.1× | 10 / 11 | 49 / 141 KB |
| crxjs/solid | 481 ms | 200 ms | 2.4× | 10 / 11 | 21 / 40 KB |
| plasmo/with-popup | 1283 ms | 64 ms | 20.1× | 8 / 12 | 154 / 239 KB |
| plasmo/with-content-scripts-ui | 1862 ms | 74 ms | 25.3× | 15 / 16 | 981 / 1102 KB |
| plasmo/with-tailwindcss | 1481 ms | 234 ms | 6.3× | 10 / 14 | 313 / 392 KB |
| plasmo/with-vue | 1514 ms | 136 ms | 11.2× | 11 / 12 | 383 / 305 KB |
| plasmo/with-svelte | 2291 ms | 104 ms | 22.0× | 14 / 16 | 224 / 136 KB |
| plasmo/with-sidepanel | 2486 ms | 75 ms | 33.0× | 8 / 12 | 154 / 239 KB |
| plasmo/with-options-ui | 1299 ms | 66 ms | 19.6× | 8 / 12 | 154 / 239 KB |
| plasmo/with-storage | 1909 ms | 83 ms | 22.9× | 12 / 17 | 553 / 486 KB |
| plasmo/with-messaging | 1579 ms | 92 ms | 17.2× | 17 / 19 | 630 / 568 KB |
| plasmo/with-tabs | 2315 ms | 68 ms | 33.9× | 10 / 14 | 295 / 240 KB |
| plasmo/with-newtab | 1447 ms | 67 ms | 21.7× | 8 / 12 | 154 / 239 KB |
| plasmo/with-src | 1405 ms | 77 ms | 18.3× | 15 / 20 | 440 / 245 KB |
| plasmo/with-locales-i18n | 1402 ms | 71 ms | 19.8× | 10 / 14 | 155 / 240 KB |
| plasmo/with-devtools | 1456 ms | 73 ms | 19.9× | 12 / 14 | 433 / 240 KB |
| plasmo/with-main-world | 1586 ms | 74 ms | 21.3× | 9 / 10 | 166 / 249 KB |
| plasmo/with-many-content-scripts | 1348 ms | 73 ms | 18.6× | 10 / 11 | 166 / 263 KB |
| plasmo/with-css-modules | 1315 ms | 79 ms | 16.5× | 10 / 15 | 300 / 386 KB |
| plasmo/with-react-router | 1493 ms | 64 ms | 23.5× | 9 / 13 | 254 / 260 KB |
| plasmo/with-redux | 1552 ms | 72 ms | 21.7× | 11 / 16 | 542 / 318 KB |
| plasmo/with-jotai | 1636 ms | 68 ms | 24.2× | 8 / 12 | 161 / 249 KB |
| plasmo/with-background | 1232 ms | 60 ms | 20.6× | 7 / 8 | 348 / 332 KB |
| extensionjs/action | 393 ms | 47 ms | 8.3× | 11 / 11 | 49 / 49 KB |
| extensionjs/action-react | 473 ms | 56 ms | 8.5× | 13 / 11 | 173 / 166 KB |
| extensionjs/action-vue | 568 ms | 116 ms | 4.9× | 13 / 11 | 114 / 114 KB |
| extensionjs/action-svelte | 724 ms | 87 ms | 8.3× | 12 / 11 | 148 / 155 KB |
| extensionjs/content-react | 913 ms | 164 ms | 5.6× | 21 / 17 | 937 / 912 KB |
| extensionjs/content-typescript | 631 ms | 69 ms | 9.2× | 13 / 13 | 47 / 65 KB |
| extensionjs/newtab-react | 1308 ms | 60 ms | 21.6× | 13 / 11 | 173 / 166 KB |
| extensionjs/sidebar | 441 ms | 56 ms | 7.9× | 12 / 13 | 60 / 91 KB |

Across the 39 that could be compared, extkit was 2.4× to 33.9× faster (median 16.5×). By tool: WXT 4.1× to 9.9×, CRXJS 2.4× to 9.4×, Plasmo 6.3× to 33.9×, Extension.js 4.9× to 21.6×. Plasmo is the slowest tool to build with (Parcel), which is why its gap is the widest. These are starter-sized projects: the gap on a large extension will differ, so run the harness on yours (below).

## What came out the same

- **Permissions, host permissions and content-script match patterns** were identical in 37 of the 39 (the two exceptions are Plasmo's MAIN-world examples, below).
- **Manifest differences were limited to file names and shims**: extkit writes `content-scripts/main.js` where CRXJS writes a hashed loader, adds `"type": "module"` to the service worker, and lists the assets a content script uses instead of CRXJS's loader chunks. WXT's popup `default_title` is not carried over.
- **One migration printed a warning:** `plasmo/with-env`, below. The others printed none.
- **The Extension.js examples** came out with the same permissions and matches, and their manifest differences are only the ones above (file names, `"type": "module"`).

## What differs on the Plasmo projects

Plasmo does a few things on its own, and extkit does them differently:

- **An empty toolbar button.** Plasmo always writes an `action` entry, even with no popup. extkit writes one only when there is a popup, so projects without a popup have no toolbar button until you add one.
- **No web-accessible CSS for content-script UIs.** Plasmo lists the CSS of a content-script UI as web accessible. extkit inlines it into the shadow root (`data-text:` imports), so the file is not needed.
- **MAIN-world content scripts are static.** Plasmo registers them from the service worker with the `scripting` API (so it adds the `scripting` permission and leaves them out of `content_scripts`). extkit writes them into `content_scripts` with `"world": "MAIN"`, which needs no permission. Two examples (`with-messaging`, `with-main-world`) therefore differ in permissions and match patterns on purpose.
- **An extra sandbox page.** `with-svelte` has a `sandbox.svelte`; extkit registers it as a sandbox page and adds the matching `content_security_policy`, which Plasmo did not.

## What did not build

Four projects have no "after" in the table:

- **`plasmo/with-env`** imports a file with `raw-env:`, where Plasmo fills `${ENV}` placeholders at build time. The migration prints a warning that names the file; replace the import with `?raw` or `import.meta.env`.
- **`plasmo/with-web-accessible-resources`** imports an SVG as a React component with `react:`. The migration warns; use an SVG plugin or an `<img>`.
- **`plasmo/with-declarative-net-request`** is only a manifest and a rules file, with no entrypoint, and extkit does not build a project with no entrypoints. The migration still moves the rules file to `public/` and fixes its path.
- **`vite-web-extension/vue-ts`** does not build with its own tool as shipped (below).

## What was not better

- **Size.** On the CRXJS React, Vue, Svelte and Solid projects, extkit's output is about 2× larger. A content script is a classic script that cannot import shared chunks, so extkit bundles the framework into it, while CRXJS loads one shared chunk for the popup and the content script. If your content script mounts a framework UI, expect this. `format: "esm"` closes the gap for scripts in the isolated world ([how and what it costs](/guide/essentials/content-script-esm): the React playground went from 452,612 to 228,378 bytes); these playgrounds use `world: "MAIN"`, which cannot use it, so the table above still shows the gap. (The WXT projects are within a few KB, apart from Svelte at 51 → 78 KB, which was not investigated.)
- **Solid is the slowest to build** (2.4× for CRXJS, 4.1× for WXT) because its JSX goes through Babel.
- **One starter was not measured.** `vite-web-extension/vue-ts` does not build with its own tool as shipped (Vite stops on an unresolved import), so there is no "before". extkit builds the migrated copy, but there is nothing to compare it with.

## Bugs these runs found

The first full runs did not pass, and were fixed before the numbers above were taken. The WXT and CRXJS runs found two:

1. **Solid projects failed to build after migration** (`jsx`/`jsxs` not found in `solid-js`). WXT's and CRXJS's Solid starters get their JSX compiler from their own Vite plugin, so their `package.json` has no Babel packages, and extkit compiled the JSX as React. extkit now detects Solid (`solid-js`, `babel-preset-solid` and `@babel/core` installed) and compiles it with Solid's preset, and `extkit migrate` adds the missing Babel packages to `devDependencies`.
2. **The manifest lost its icons** when `srcDir` was `src` and `public/` sat beside it (the WXT Svelte starter). Icon discovery looked in `src/public`; it now follows the project's `publicDir`.

Both have tests.

The Plasmo and Extension.js runs found twelve more, all fixed with tests:

3. **`content.tsx` next to `popup.tsx`** (Plasmo's single-file content script, as in `with-tailwindcss`) was not found, so the project built without its content script.
4. **Vue and Svelte content-script UIs** (`contents/*.vue`, `contents/*.svelte`) were not found either. They are now found, their `config` is read (including the typed `config: PlasmoCSConfig = {` form), and a generated content script mounts the component in a shadow root, with Plasmo's hooks (`getStyle`, anchors) kept.
5. **A plain content script with no `config`** (`contents/hello.ts`) made the migrated project fail to build ("missing `matches`"). Plasmo runs these on every page, so the migration now writes `<all_urls>` explicitly.
6. **`data-text:~style.css`** (no slash after the tilde) looked in the project root instead of `src/`, so a Plasmo project with a `src/` folder failed.
7. **Svelte 4 projects did not build** as popups or options pages: extkit's generated mount file used Svelte 5's `mount`. It now falls back to `new Component({ target })`.
8. **`author`** in `package.json` was not copied into the manifest, as Plasmo does.
9. **The `storage` permission** was missing when a project uses `@plasmohq/storage`, as Plasmo adds it. The storage calls would have failed at runtime.
10. **The `scripting` permission** was missing when the code calls `chrome.scripting` (the build check caught this one).
11. **`url:./page.html`, `data-text:./x.css` and the other scheme imports** kept their old relative path after the file moved to `entrypoints/`, so they stopped resolving. They move with the file now.
12. **Manifest paths with Plasmo's `~` alias** (`~rules/test.json`) pointed at nothing. The migration rewrites them and copies the file to `public/`.
13. **`raw-env:` and `react:` imports** failed with "could not resolve" and no hint. The migration now warns, naming the file.
14. **A slowdown I introduced while fixing 9 and 10**: reading the project's sources went through `node_modules`, which added 70 ms to every Plasmo build. It was caught by the profile of these runs and fixed before the commit.

The full list is in [`bench/case-studies.json`](https://github.com/UnarchiveTech/ExtKitJS/blob/main/bench/case-studies.json).

## Real projects, not starters

The same comparison on public repositories (WXT, 1 build each) is in the [benchmark page](/guide/benchmarks): from 3.3× to 26× faster, two projects that failed with `wxt build` and built with extkit, and an untouched Plasmo project 18× faster than Plasmo itself (best samples: 79 ms against 1,433 ms). Those runs are single builds on one machine, so treat them as examples.

## Run it on your project

The harness measures the projects above:

```bash
bun run build:cli
BENCH_ITERATIONS=5 bun run bench/case-study.ts            # all 26
BENCH_ITERATIONS=5 bun run bench/case-study.ts wxt/react  # one
```

For your own project, the steps are the same by hand: time your build, `bunx extkitjs migrate . --write`, then time `extkit build`. See [Migrate in 3 steps](/guide/migration-from-wxt).
