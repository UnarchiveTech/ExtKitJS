# Benchmark history

Scheduled runs of `bench/ci.ts` on GitHub-hosted runners. Median cold build, extkit against each tool measured in the same run. Runners differ between runs, so compare the ratios, not the milliseconds.

| Date | Commit | WXT | Extension.js | Plasmo | CRXJS | vite-plugin-web-extension | Bedframe | webextension-toolbox | Case studies (median) | Gates |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2026-12-28 | `b27f173` | 6.9x | 6.2x | 9.9x | - | - | - | 15.1x | 9.7x | 8 failed |
