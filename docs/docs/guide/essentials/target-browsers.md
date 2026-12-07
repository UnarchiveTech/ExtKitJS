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

Outputs are written to `dist/<browser>-mv<mv>` by default (for example, `dist/chrome-mv3`, `dist/firefox-mv3`).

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

It resolves `{ ok, stage, outDir, manifestPath, requiresMacOS, message }` plus any resolved `projectLocation` / `bundleIdentifier` / `developmentTeam` and the `commandArgs` it would run. `stage` is one of `assets-missing`, `assets-ready-macos-required`, `xcode-error`, or `xcode-ready`; on a non-macOS host it reports `requiresMacOS: true` and never runs `xcrun`. The `extkit safari` command wraps the same function (`--app-name`, `--bundle-id`, `--team`, `--macos-only`, `--force`, `--dry-run`, `--json`).
