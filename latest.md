# Benchmarks 2026-12-28

linux x64, 4 x AMD EPYC 9V74 80-Core Processor. Bun 1.5.0. Commit `b27f173`. Median of 5 cold builds, wall time including CLI start-up.

Versions: wxt 0.21.5, plasmo 0.90.5, extension.js 4.6.0, webextension-toolbox 7.1.1, webpack 5.105.4.

**8 gates failed**

- frameworks: CRXJS (Vite) was not measured
- frameworks: vite-plugin-web-extension was not measured
- frameworks: Bedframe was not measured
- case-studies: plasmo/with-messaging migrated with different permissions or content-script matches
- case-studies: plasmo/with-env does not build with extkit after migration
- case-studies: plasmo/with-declarative-net-request does not build with extkit after migration
- case-studies: plasmo/with-main-world migrated with different permissions or content-script matches
- case-studies: plasmo/with-web-accessible-resources does not build with extkit after migration

## compare-all

| Tool | Tool (ms) | extkit (ms) | Faster by |
| --- | ---: | ---: | ---: |
| WXT | 513 | 75 | 6.9x |
| Extension.js | 460 | 75 | 6.2x |
| Plasmo | 1776 | 179 | 9.9x |

## toolbox

| Tool | Tool (ms) | extkit (ms) | Faster by |
| --- | ---: | ---: | ---: |
| webextension-toolbox | 1003 | 66 | 15.1x |

## case-studies

| Tool | Tool (ms) | extkit (ms) | Faster by |
| --- | ---: | ---: | ---: |
| wxt/vanilla | 691 | 86 | 8.0x |
| wxt/react | 742 | 104 | 7.2x |
| wxt/vue | 789 | 177 | 4.5x |
| wxt/svelte | 910 | 120 | 7.6x |
| wxt/solid | 856 | 250 | 3.4x |
| crxjs/vanilla | 333 | 70 | 4.8x |
| crxjs/react | 973 | 107 | 9.1x |
| crxjs/vue | 794 | 188 | 4.2x |
| crxjs/svelte | 891 | 144 | 6.2x |
| crxjs/solid | 588 | 261 | 2.3x |
| plasmo/with-popup | 1607 | 104 | 15.4x |
| plasmo/with-content-scripts-ui | 2208 | 120 | 18.3x |
| plasmo/with-tailwindcss | 1949 | 288 | 6.8x |
| plasmo/with-vue | 1921 | 199 | 9.7x |
| plasmo/with-svelte | 2512 | 166 | 15.1x |
| plasmo/with-sidepanel | 1634 | 104 | 15.7x |
| plasmo/with-options-ui | 1704 | 107 | 15.9x |
| plasmo/with-storage | 1876 | 148 | 12.7x |
| plasmo/with-messaging | 1960 | 158 | 12.4x |
| plasmo/with-tabs | 1693 | 105 | 16.1x |
| plasmo/with-newtab | 1631 | 102 | 16.0x |
| plasmo/with-src | 1786 | 118 | 15.2x |
| plasmo/with-locales-i18n | 1625 | 107 | 15.1x |
| plasmo/with-devtools | 1855 | 113 | 16.5x |
| plasmo/with-main-world | 1606 | 112 | 14.4x |
| plasmo/with-many-content-scripts | 1711 | 110 | 15.5x |
| plasmo/with-css-modules | 1730 | 122 | 14.2x |
| plasmo/with-react-router | 1843 | 110 | 16.8x |
| plasmo/with-redux | 2038 | 138 | 14.8x |
| plasmo/with-jotai | 1772 | 108 | 16.5x |
| plasmo/with-background | 1500 | 125 | 12.0x |
| extensionjs/action | 484 | 73 | 6.6x |
| extensionjs/action-react | 590 | 82 | 7.2x |
| extensionjs/action-vue | 703 | 159 | 4.4x |
| extensionjs/action-svelte | 742 | 129 | 5.8x |
| extensionjs/content-react | 1029 | 180 | 5.7x |
| extensionjs/content-typescript | 612 | 82 | 7.4x |
| extensionjs/newtab-react | 589 | 86 | 6.9x |
| extensionjs/sidebar | 545 | 82 | 6.6x |

## dev-save

Time from saving a file in a running `extkit dev` to its rebuilt line (bench/fixture-heavy (one of 150 small components that popup and options import; the background script; a content script)). Ceiling 300 ms.

| Saved file | Median (ms) | Min (ms) | Max (ms) | In the build itself (ms) |
| --- | ---: | ---: | ---: | ---: |
| component | 140 | 132 | 160 | 119 |
| background | 143 | 130 | 175 | 122 |
| contentScript | 160 | 154 | 170 | 139 |
