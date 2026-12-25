# extkit build

```bash
extkit build [dir]
```

Builds the extension for production into `dist/<browser>-mv<n>` and writes its `manifest.json`. It also runs the [build checks](/guide/essentials/build-checks) and stops when one fails.

```text
$ extkit build
extkit build (default) complete in 34.2ms -> dist/chrome-mv3 (5 files)
```

## Choosing what to build

| Flag | Builds |
| :--- | :--- |
| *(none)* | The browser from `--browser`, or the project config, or Chrome. If the config lists `targets`, all of them |
| `--browser, -b <name>`, `--mv <2\|3>` | One browser and manifest version |
| `--all` | Every browser in the project's `targets`; Chrome, Firefox and Safari when it has none |
| `--matrix` | Chrome MV3 and MV2, Firefox MV3 and MV2, Safari MV3 |
| `--targets chrome-mv3,firefox-mv2` | An exact list. `--target <spec>` takes one |
| `--filter-entrypoint <name>` | Only that entrypoint (repeatable) |
| `--affected` | In a folder with several extensions, only the ones your uncommitted changes touch. `--changed a.ts,b.ts` names the changed files instead of asking git |

Build several targets in one run: they share caches, so the second is faster than the first.

## Output and size

`--analyze` lists every output file by size, the build stages' timings, which plugins ran in each pass, and an estimate of the popup's JavaScript and CSS:

```text
$ extkit build --analyze
extkit build (default) complete in 27.19ms -> dist/chrome-mv3 (5 files)
     1.73 KB  background.js
     1.66 KB  chunks/index-56pjrfdk.js
     0.31 KB  manifest.json
     0.13 KB  popup/index.html
     0.10 KB  _locales/en/messages.json
  Total: 3.94 KB
  Stages: config=0.72ms, discover=2.06ms, passes=11.58ms, assets=1.65ms, manifest=0.42ms, swap=1.19ms
  UI payload estimate: JS=1.66 KB, CSS=0.00 KB
```

## What changed since the last build

Every production build writes a record next to the build folder, for example `dist/chrome-mv3.build-info.json` (never inside it, so it is not in your store zip). It holds the time, the extension version, the git commit, and the size of every file. The build prints one line from it:

```
  since the last build: 1 added, 2 changed (+1.2 KB)
```

The build also prints how the background was built: `background: classic`, or `background: module (why)`, for example `module (it calls import("pkg"), which a classic service worker cannot)`. A classic background starts faster; see [Background script](/guide/essentials/configuration#background-script-classic-or-module).

The record also lists which files were added, removed and changed. `extkit dev` does not write it, because it rebuilds on every save.

To keep the build before this one, set `keepPreviousBuild: true` in `extkit.config`. Each build then leaves the one before it as `dist/chrome-mv3-backup`. Only one earlier build is kept, and the folder is replaced on the next build. It is off by default, since it doubles the size of `dist/`.

## Other flags

| Flag | Meaning |
| :--- | :--- |
| `--mode <development\|production>` | The build mode, available as `import.meta.env.MODE` and passed to a function-style `manifest` as `mode`. The default is `production`; any other value exits with `2` |
| `--drop-console` | Remove `console` calls from the output |
| `--vendor-version <n>` | Target browser version, passed to a function-style `manifest` as `env.vendorVersion` |
| `--copy-ignore <glob>` | Skip matching files when copying `public/` (repeatable) |
| `--compile-ignore <glob>` | Skip matching files when looking for entrypoints (repeatable) |
| `--debug` | Verbose logging |
| `--save` | Write the browser, manifest version and the flags above into `.extkitrc.json` |

## When it fails

A failed [build check](/guide/essentials/build-checks), such as `MISSING_PERMISSION`, exits with `1` and prints the file, the line and the fix. To build anyway, set `checks: { failOn: [] }` in `extkit.config.ts`. An invalid target such as `--targets chrome-mv9` exits with `2`.

## See also

- [`extkit pack`](/cli/pack) to make the archive
- [Build Checks](/guide/essentials/build-checks)
- [Target Browsers](/guide/essentials/target-browsers)
