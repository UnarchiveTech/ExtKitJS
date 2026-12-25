# Safari

Safari runs the same WebExtensions code as Chrome and Firefox, but it supports fewer APIs and manifest keys, and it ships extensions inside a macOS or iOS app. This page covers the gaps that `extkit audit` cannot see, because they depend on how you call an API and not on the manifest.

Build and wrap an extension with `extkit build -b safari` and `extkit safari` (see [Target browsers](/guide/essentials/target-browsers#safari-xcode-conversion)). Safari's own behavior is documented by Apple in [Assessing your Safari web extension's browser compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility). The lists below follow that page. It does not say which Safari version it was last updated for, so check a feature on a real Safari before you depend on it.

> [!NOTE]
> Safari ignores unsupported manifest keys and unsupported JavaScript APIs instead of failing to load. A feature can therefore silently do nothing. Test on Safari itself.

## Try it in Safari

```bash
bunx extkitjs safari --run
```

This builds for Safari, converts the build to an Xcode project (in `.extkit/safari`), builds the macOS app with `xcodebuild`, and opens it, which registers the extension with Safari. It takes about 25 seconds the first time. It needs Xcode, with `xcode-select` pointing at it (`sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`).

Safari does not let a tool turn an extension on, so the command prints the last steps for you:

1. Safari > Settings > Advanced: tick "Show features for web developers".
2. Develop > Allow Unsigned Extensions. Safari resets this each time it quits.
3. Safari > Settings > Extensions: tick the extension and allow website access.
4. On the first visit to a site, Safari shows a warning on the extension icon and the content script does not run yet. Click the icon, choose Allow, then refresh the page. (We saw exactly this with the probe in `examples/shadow-css-csp`: no injection on the first load, injected after Allow and a refresh.)

The app is signed ad hoc, which is why step 2 is needed. With `--team <id>` (or `safari.developmentTeam` in the config) it is signed with your team instead, and only step 3 remains. A manifest without a `description` fails to load in Safari; `extkit audit` reports that as `MISSING_DESCRIPTION`.

`extkit doctor` checks the toolchain for you on a Mac when the project targets Safari (`browser: "safari"`, a `safari` config block, or `doctor -b safari`). `safari-xcode` warns when only the command line tools are selected, which hides `xcodebuild` and the converter, and gives the `sudo xcode-select -s` fix. `safari-converter` warns when `safari-web-extension-converter` can't be found. Doctor can't see whether you ticked "Allow Unsigned Extensions", because Safari keeps that setting private.

## On Windows or Linux

Safari extensions can only be wrapped, signed and run on a Mac with Xcode, so there is no way around that on another system. What still works anywhere:

- `extkit build -b safari` builds the extension files to `dist/safari-mv3`, and `extkit audit` checks them.
- `extkit safari` and `extkit publish` check that the build is there, then stop with "Xcode wrapping requires macOS with Xcode". They do not create an Xcode project, and nothing breaks for the other browsers.
- `extkit pack --all` skips Safari on every system and tells you to run `extkit safari`; the other browsers are packed as usual.
- `extkit doctor` runs the Xcode check only on a Mac, so it reports nothing about it elsewhere.

To ship to Safari from Windows or Linux, run `extkit safari` on a Mac: a colleague's, or a macOS runner in your CI (GitHub Actions has `macos-latest`). Commit nothing generated; the Mac builds from the same source.

## What `extkit audit` already reports

For a Safari build, the audit warns about these manifest problems. See [Finding codes](/guide/essentials/finding-codes#browser-targets) for each.

| Code | Meaning |
| :--- | :--- |
| `SAFARI_UNSUPPORTED_PERMISSION` | `sidePanel`, `declarativeNetRequestWithHostAccess`, `webRequestBlocking` or `identity` |
| `SAFARI_OFFSCREEN_MIN_VERSION` | `offscreen` needs Safari 27.3 or later |
| `SAFARI_FILE_SCHEME_IGNORED` | `file:` patterns in permissions are ignored |
| `SAFARI_UPDATE_URL` | `update_url` is unsupported; the App Store delivers updates |
| `SAFARI_EXTERNALLY_CONNECTABLE_IDS` | `externally_connectable.ids` is unsupported |
| `SAFARI_GECKO_KEY` | Firefox-only `browser_specific_settings.gecko` |
| `SAFARI_DYNAMIC_URL_WAR` | `use_dynamic_url: true` has limited support |

## API gaps

### Storage

| API | Safari behavior |
| :--- | :--- |
| `storage.sync` | The area exists, but data does not sync between devices. |
| `storage` (local) | 5 MB limit. Requesting `unlimitedStorage` grants unlimited storage in Safari 16+ (10 MB before). |
| `storage.session` | Safari 16.4+. |

### Scripting and tabs

| API | Safari behavior |
| :--- | :--- |
| `scripting.executeScript` | `injectImmediately` is not supported. |
| `scripting.insertCSS`, `scripting.removeCSS` | `origin`, `allFrames` and `frameIds` are not supported. |
| `scripting.registerContentScripts` and the related get, unregister and update calls | Safari 16.4+. |
| `tabs.executeScript` | `matchAboutBlank` and `runAt` are not supported. |
| `tabs.insertCSS`, `tabs.removeCSS` | `matchAboutBlank`, `runAt`, `cssOrigin`, `allFrames` and `frameId` are not supported. |
| `tabs.move`, `tabs.highlighted`, `tabs.update({ highlighted })` | Not supported. |
| `tabs.getZoomSettings`, `tabs.setZoomSettings`, `tabs.onZoomChange` | Extensions cannot change zoom on websites. |
| `tabs.captureVisibleTab` | Does not need the `<all_urls>` permission. |
| `tabs.detectLanguage` | Returns `und` on macOS 10.15 and earlier, and may include a country code (`en-US`). |

The `tabs` permission needs host permission in Safari to be useful.

### Network and navigation

| API | Safari behavior |
| :--- | :--- |
| `webRequest` | Not available on iOS. Blocking and `BlockingResponse` are unsupported, and no event accepts `opt_extraInfoSpec`. `RequestFilter` and `ResourceType` work. Use `permissions.webRequest` (macOS only), not `webRequestBlocking`. |
| `webRequest.HTTPHeaders` | `cookies` is not supported. |
| `webNavigation` | `onCreatedNavigationTarget`, `onReferenceFragmentUpdated`, `onTabReplaced` and `onHistoryStateUpdated` are not supported, nor are `transitionType` and `transitionQualifiers`. |
| `cookies` | `onChanged` is not supported. |

### Other APIs

| API | Safari behavior |
| :--- | :--- |
| `identity` | Not supported. Start the OAuth flow in a new tab. |
| `runtime` | `setUninstallURL` and `onUpdateURL` are not supported. |
| `contextMenus`, `menus` | Not supported on iOS. |
| `windows.create`, `windows.remove`, `windows.update` | Not supported on iOS. |
| `WindowType` | `panel`, `app` and `devtool` are not supported. |
| `devtools`, `devtools_page` | Safari 16+. |

### Background pages

On iOS, set `persistent` to `false` for a background page. With manifest version 3, all background pages are non-persistent in Safari, so keep state in `storage` and not in module variables.

## Newer Safari releases

Safari 27.3 (December 2026) added the `offscreen` API, `scripting.ExecutionWorld`, and `setAccessLevel()` on the local and sync storage areas, according to Apple's [WebKit features post](https://webkit.org/blog/18661/webkit-features-for-safari-27-3/). Apple's compatibility page above does not mention them yet.

## Tips

- Use `chrome.*` or `browser.*`. Safari supports both namespaces, and both callbacks and promises.
- Feature-detect an API before you call it, and keep a fallback.
- Run `extkit safari`, build the generated Xcode project, and enable the extension in Safari's settings to test for real.

## See also

- [extkit safari](/cli/safari)
- [Publishing](/guide/essentials/publishing)
- [Target Browsers & Manifest Versions](/guide/essentials/target-browsers)
