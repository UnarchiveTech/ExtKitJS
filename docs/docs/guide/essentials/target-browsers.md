# Target Browsers & Manifest Versions

Build for Chrome, Firefox, and Safari—in both Manifest V3 and Manifest V2—from a single codebase.

## CLI Target Flags

```bash
# Chrome MV3 (default)
bunx bunext build --browser chrome --mv 3

# Chrome MV2
bunx bunext build --browser chrome --mv 2

# Firefox MV3 or MV2
bunx bunext build --browser firefox --mv 3
bunx bunext build --browser firefox --mv 2

# Safari WebExtension
bunx bunext build --browser safari
```

Outputs are written to `dist/<browser>-mv<mv>` by default (for example, `dist/chrome-mv3`, `dist/firefox-mv3`).

## Browser-Specific Manifest Mapping

`bunext` automatically adapts `manifest.json` fields to each target browser:

| Feature | Chrome MV3 | Firefox (MV2 / MV3) | Safari |
| :--- | :--- | :--- | :--- |
| **Background** | `background.service_worker` | `background.scripts` | `background.service_worker` / `scripts` |
| **Side Panel** | `side_panel.default_path` | `sidebar_action.default_panel` | `side_panel` / `sidebar_action` |
| **Action** | `action` (MV3) / `browser_action` (MV2) | `action` / `browser_action` | `action` |
| **Packaged Archive** | `.zip` | `.xpi` | `.zip` + Xcode project via `convertSafariExtension()` |

## Dynamic Manifest per Target

Pass a function to `manifest` in `bunext.config.ts` to customize fields per `browser`, `manifestVersion`, and `mode`:

```ts
import { defineConfig } from "bunext";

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

`bunext` exports `convertSafariExtension()` to wrap your built extension using Apple's `xcrun safari-web-extension-converter` on macOS:

```ts
import { convertSafariExtension } from "bunext";

await convertSafariExtension({
  extensionDir: "dist/safari-mv3",
  appName: "MyExtension",
  bundleIdentifier: "com.example.myextension",
});
```
