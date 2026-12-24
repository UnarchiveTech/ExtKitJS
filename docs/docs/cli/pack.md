# extkit pack

```bash
extkit pack [dir]
```

Builds the extension (unless you give it a build), checks it, and writes the archive you upload: `.zip` for Chrome, Edge and Safari, `.xpi` for Firefox.

```text
$ extkit pack --browser firefox
extkit pack complete -> .extension/firefox-mv3.xpi
```

The archive goes next to the build folder: `.extension/chrome-mv3` becomes `.extension/chrome-mv3.zip`.

## The gate

Before it writes anything, `pack` runs the [audit](/cli/audit) on the build. It stops with exit code `1` when:

- the audit has an error-level finding, or
- the build asks for a permission or site the previous release did not have (a permission escalation).

Pass `--allow-escalation` when the new permission is intended. The previous release is the manifest saved by the last `publish`, or the file you give with `--prev`.

`pack` also refuses to include `key.pem` and `.env*` files.

| Flag | Meaning |
| :--- | :--- |
| `--browser, -b`, `--mv` | Target browser and manifest version |
| `--all` | Pack every browser in the project's `targets` (chrome and firefox if none are set). Not with `--from-build` or `--zip` |
| `--from-build <dir>` | Pack a build you already made, instead of building. It must contain a `manifest.json` |
| `--zip <path>` | Write the archive here |
| `--filename <template>` | Name the archive in `.extension/`, with `[name]`, `[version]` and `[vendor]`, for example `[name]-[version]-[vendor]`. The extension is added |
| `--prev <manifest>` | The manifest to compare permissions with |
| `--allow-escalation` | Let new permissions through |
| `--vendor-version`, `--copy-ignore`, `--compile-ignore` | Same as [`extkit build`](/cli/build) |

Archives are reproducible when you set `SOURCE_DATE_EPOCH`. See [Environment & Store Credentials](/guide/essentials/environment-and-credentials#reproducible-archives-source-date-epoch).

## See also

- [Publishing](/guide/essentials/publishing)
- `extkit bundle` makes a submission folder with the archive, its SHA-256 and metadata, for stores that ask for source
