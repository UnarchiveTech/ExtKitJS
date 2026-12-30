# Target Browsers & Manifest Versions

Build for Chrome, Firefox, and Safari, in both Manifest V3 and Manifest V2, from a single codebase.

## CLI Target Flags

```bash
# Chrome MV3 (default)
bunx extkitjs build --browser chrome --mv 3

# Chrome MV2
bunx extkitjs build --browser chrome --mv 2

# Firefox MV3 or MV2
bunx extkitjs build --browser firefox --mv 3
bunx extkitjs build --browser firefox --mv 2

# Safari WebExtension
bunx extkitjs build --browser safari
```

For a Firefox build, addons.mozilla.org needs a data collection declaration from every new extension. Without it `extkit audit` reports `FIREFOX_DATA_COLLECTION`. Add it to `extkit.config`; use `required: ["none"]` if you collect no data:

```ts
export default defineConfig({
  manifest: {
    browser_specific_settings: {
      gecko: { data_collection_permissions: { required: ["none"] } },
    },
  },
});
```

Outputs are written to `dist/<browser>-mv<mv>` by default (for example, `dist/chrome-mv3`, `dist/firefox-mv3`).

## Live dev in Edge and Opera

`extkit dev -b edge` and `-b opera` start the browser, load the extension over DevTools and reload it, the same way as Chrome. extkit looks for Edge and Opera where they install themselves. An installed one is always preferred; only when none is found does dev fall back to the Chromium that `extkit install-browser` fetches, and it prints a line saying so. To use another copy, pass `--chromium-binary <path>`, set `EDGE_BINARY`, or set `webExt.binaries.edge` (or `.opera`).

| Browser | Checked in real browser | Notes |
| :--- | :--- | :--- |
| Chrome | Yes, on every push, on Linux, macOS and Windows | |
| Edge | Yes, on every push, on Linux, macOS and Windows (`e2e / real Edge`); also by hand on macOS (Edge 159) | Needs Edge 139 or newer. On Windows it failed once in CI (a live content-script update did not reach the open tab) and has passed since; watch it |
| Opera | Yes, by hand on macOS (Opera 142): `bun run test:e2e:opera` | No CI runner has Opera, so it is not checked on every push. It accepts `Extensions.loadUnpacked` over its debugging port like Chrome does |

## Ladybird (experimental)

`extkit build -b ladybird` and `extkit dev --open -b ladybird` work with [Ladybird](https://ladybird.org/) 2026.51 or newer (macOS and Linux, alpha). The build is the Firefox one (`background.scripts`, `browser_specific_settings`, `sidebar_action`), because Ladybird reads Firefox-style manifests and rejects a Chrome Manifest V3 service-worker background. `dev --open` starts Ladybird with its own profile and `--load-extension`. extkit looks for it in `/Applications/Ladybird.app` on macOS and `ladybird` in your PATH on Linux; to use another copy set `EXTKIT_LADYBIRD_BINARY`, `LADYBIRD_BINARY` or `webExt.binaries.ladybird`.

What works and what does not, checked by hand on macOS with Ladybird 2026.52.0 (not in CI):
- Build, load, content scripts and the dev client that reloads on save: yes.
- `test`, `smoke`, `verify` and the control bridge's `eval` and `open`: not yet. extkit has no debugging connection to Ladybird, so these stop with a message.
- Store publishing: Ladybird has no extension store; share the zip.
- Known Ladybird limits: no Manifest V3 service-worker-only background, and extensions do not run in private windows.

## Browser-Specific Manifest Mapping

`extkit` automatically adapts `manifest.json` fields to each target browser:

| Feature | Chrome MV3 | Firefox (MV2 / MV3) | Safari |
| :--- | :--- | :--- | :--- |
| **Background** | `background.service_worker` | `background.scripts` | `background.service_worker` / `scripts` |
| **Side Panel** | `side_panel.default_path` | `sidebar_action.default_panel` | `side_panel` / `sidebar_action` |
| **Action** | `action` (MV3) / `browser_action` (MV2) | `action` / `browser_action` | `action` |
| **Packaged Archive** | `.zip` | `.xpi` | `.zip` + Xcode project via `convertSafariExtension()` |

## Dynamic Manifest per Target

Pass a function to `manifest` in `extkit.config.ts` to customize fields per `browser`, `manifestVersion`, and `mode`:

```ts
import { defineConfig } from "extkitjs";

export default defineConfig({
  manifest: ({ browser, manifestVersion, mode }) => ({
    name: mode === "development" ? "[DEV] My Extension" : "My Extension",
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: { id: "my-extension@example.com" },
          },
        }
      : {}),
    ...(manifestVersion === 2
      ? { permissions: ["storage", "tabs"] }
      : { permissions: ["storage"], host_permissions: ["https://*/*"] }),
  }),
});
```

## Safari Xcode Conversion

`extkit` exports `convertSafariExtension()` to verify built Safari assets and wrap them with Apple's `xcrun safari-web-extension-converter` on macOS:

```ts
import { convertSafariExtension } from "extkitjs";

const result = await convertSafariExtension({
  outDir: "dist/safari-mv3",
  appName: "MyExtension",
  bundleIdentifier: "com.example.myextension",
  projectLocation: "safari-xcode",
  developmentTeam: "ABCDE12345",
  appIcon: "assets/icon.png",
  macOsOnly: false,
  forceRegenerate: false,
  dryRun: false,
});

console.log(result.stage, result.manifestPath, result.requiresMacOS);
```

| Option | Required | Purpose |
| :--- | :---: | :--- |
| `outDir` | ✅ | Built assets directory containing `manifest.json` |
| `appName` | ✅ | Xcode app/target name |
| `bundleIdentifier` | - | Bundle ID passed to the converter |
| `projectLocation` | - | Output directory for the generated Xcode project |
| `developmentTeam` | - | Apple development team for signing |
| `appIcon` | - | Icon copied into the app wrapper |
| `macOsOnly` | - | Restrict the generated project to macOS |
| `forceRegenerate` | - | Rebuild an existing Xcode project |
| `dryRun` | - | Resolve stage and command without executing `xcrun` |

It resolves `{ ok, stage, outDir, manifestPath, requiresMacOS, message }` plus any resolved `projectLocation` / `bundleIdentifier` / `developmentTeam` and the `commandArgs` it would run. `stage` is one of `assets-missing`, `assets-ready-macos-required`, `xcode-error`, or `xcode-ready`; on a non-macOS host it reports `requiresMacOS: true` and never runs `xcrun`. The `extkit safari` command wraps the same function (`--app-name`, `--bundle-id`, `--team`, `--project-location`, `--run`, `--macos-only`, `--force`, `--dry-run`, `--json`). It writes the Xcode project to `.extkit/safari` by default, which `extkit init` git-ignores, so it never lands next to your `package.json`. Change that with `--project-location <dir>` or `safari: { projectLocation }` in `extkit.config.ts`; a relative path is resolved from the project root. Calling `convertSafariExtension()` directly has no default and uses the converter's own (the current directory).

## See also

- [Safari](/guide/essentials/safari)
- [Manifest & Permissions](/guide/essentials/manifest-and-permissions)
- [Build Checks](/guide/essentials/build-checks)
- [Compatibility Matrix (WXT / Plasmo / Extension.js)](/guide/compatibility-matrix)
