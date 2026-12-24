# extkit safari

```bash
extkit safari [dir] [--run] [--team <id>] [--bundle-id <id>] [--dry-run]
```

Safari runs extensions inside a macOS app, so a Safari build has to be wrapped in an Xcode project. `extkit safari` builds for Safari (when `.extension/` has no Safari build) and runs Apple's `safari-web-extension-converter` on it. The project goes to `.extkit/safari`. It needs a Mac with Xcode.

```text
$ extkit safari --dry-run
Dry-run: xcrun safari-web-extension-converter .extension/safari-mv3 --app-name app --no-open --no-prompt --project-location .extkit/safari
```

On a terminal the command shows a spinner with the step and the seconds so far (building the app with Xcode can take a minute). In a pipe, in CI, with `--json` or with `--dry-run` it prints only the result, as before.

`--dry-run` prints the converter command and runs nothing. Without `--run`, the command stops after it makes the Xcode project. With `--run` it also builds the macOS app with `xcodebuild` and opens it, which registers the extension with Safari. The steps you finish by hand in Safari (Allow Unsigned Extensions, enabling the extension) are on the [Safari guide](/guide/essentials/safari).

| Flag | Meaning |
| :--- | :--- |
| `--run` | Build the app and open it |
| `--team <id>` | Your Apple developer team, for signing. Without it the app is signed ad hoc |
| `--bundle-id <id>` | The app's bundle identifier |
| `--app-name <name>` | The app's name. The default is the extension's name |
| `--project-location <dir>` | Where to write the Xcode project. The default is `.extkit/safari` |
| `--macos-only` | Make a macOS app only, with no iOS target |
| `--force`, `-f` | Regenerate the project even if it exists. Without it, a second run stops with a message saying the project exists, because Apple's converter aborts silently when it would overwrite one |
| `--dry-run` | Print the converter command only |
| `--json` | Machine-readable output |

All of `team`, `bundleId`, `appName`, `projectLocation`, `macOsOnly` and `forceRegenerate` can be set once in the `safari` block of `extkit.config.ts`; a flag overrides it.

To ship to the App Store, use `extkit publish --target safari`. See [Publishing](/guide/essentials/publishing#safari).
