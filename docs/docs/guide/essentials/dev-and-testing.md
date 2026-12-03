# Dev, Test, Audit & Pack

`bunext` includes the entire extension lifecycle in a single CLI—no separate watcher, test harness, linter, or zip scripts required.

## Live Dev Mode (`bunext dev`)

```bash
bunx bunext dev --browser chrome --port 3000 --open
```

- Watches `rootDir` (including `entrypoints/`, `bunext.config.ts`, `public/`), rebuilds incrementally, and serves UI pages (or an HTML build-error overlay / `404` diagnostic on missing paths).
- Injects a lightweight WebSocket client (`__bunext_reload.js`) on `ws://127.0.0.1:<port>/__bunext_reload` to auto-reload the extension on change.
- Launches Chrome or Firefox directly with the unpacked extension loaded when `--open` is passed (`findBrowserExecutable()`, `launchExtensionBrowser()`, and `WebDriverBiDiClient`).

## Testing with `bun test` (`bunext test`)

`bunext` ships `createExtensionTestContext()`, `createFakeStorage()`, and `createFakeBrowserApi()` so you can test built manifests, emitted files, popup HTML, storage, and RPC messaging in milliseconds:

```ts
import { describe, expect, test } from "bun:test";
import { createExtensionTestContext } from "bunext";

describe("my extension", () => {
  test("builds MV3 manifest and popup", async () => {
    const ctx = await createExtensionTestContext(process.cwd(), {
      browser: "chrome",
      manifestVersion: 3,
    });

    expect(ctx.manifest.manifest_version).toBe(3);
    const popupHtml = await ctx.getPopupHtml();
    expect(popupHtml).toContain("<html");

    await ctx.storage.set({ theme: "dark" });
    expect(await ctx.storage.get("theme")).toEqual({ theme: "dark" });
  });
});
```

Run tests with:

```bash
bunx bunext test
```

## Pre-Submission Store Audit (`bunext audit`)

Catch Chrome Web Store / Firefox AMO review blockers before uploading:

```bash
bunx bunext audit --prev ./release/prev-manifest.json --strict --baseline ./audit-baseline.json
```

`auditExtension()` checks for:
- **Undeclared API permissions** (detects `chrome.*` / `browser.*` usage vs declared `permissions`).
- **Unused declared permissions** (flags over-privileged manifests).
- **Permission escalation** when compared against `--prev old-manifest.json`.
- **Cross-locale key parity** across `locales/*.json` (`LOCALE_MISSING_KEY`).
- **Generated `manifest.json` schema checks** (`default_locale`, MV2 vs MV3 `action`/`host_permissions`/`web_accessible_resources`).
- **CSP blockers** such as `eval()` or unsafe inline patterns.

Exits non-zero if any `"error"` findings (or `"warn"` findings with `--strict`) are reported, making it CI-ready.

## Multi-Target Build, Pack & Publish (`bunext build`, `bunext pack`, `bunext publish`)

```bash
# Build all browsers + print bundle size breakdown
bunx bunext build --all --analyze

# Chrome / Edge / Safari -> .zip | Firefox -> .xpi (blocks key.pem / .env* secrets)
bunx bunext pack --browser chrome
bunx bunext pack --browser firefox

# Upload to Chrome Web Store, Firefox AMO, or Edge Add-ons using env credentials
bunx bunext publish --target chrome --zip dist/chrome-mv3.zip --dry-run
```
