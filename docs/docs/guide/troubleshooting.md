---
description: "Find an ExtKitJS problem by the message you see, with the cause and the fix for each."
---

# Troubleshooting

Find your problem by what you see. Every message below is the one ExtKitJS prints. For anything unexpected, run the command again with `EXTKIT_DEBUG=1` in front of it to see the full stack trace, for example `EXTKIT_DEBUG=1 bunx extkit build`.

## The tool will not start

### `bun: command not found`, or "Bun 1.5.0 or newer is required"

ExtKitJS runs on [Bun](https://bun.sh) 1.5.0 or newer. Install it, open a new terminal, and check with `bun --version` (`bun upgrade` updates an old one). If you use `npx extkitjs` and Bun is missing, it says "extkit needs the Bun runtime" and shows the install command for your system.

### `No extension found here: there is no entrypoints folder`

You ran a command in a folder that is not an extension project. Go into the project (the folder with `extkit.config.ts`), or pass the folder: `extkit build my-ext`. To start a new project: `extkit init my-ext`.

### `Unknown command: "biuld"`

A typo. The message names the nearest real command ("Did you mean build?"). `extkit help` shows how to start and `extkit help --all` lists every command.

### I do not know what an option does

`extkit <command> --help`, for example `extkit build --help`, lists the options and examples for that command.

## The build fails

### `Bundle failed`, with a file, line and column

A mistake in your code, shown as `entrypoints/background.ts:1:11  Unexpected ;` followed by the line. Open that file at that line. The same message appears for an import that cannot be found (`Could not resolve: "…"`): check the spelling and that the package is installed with `bun install`.

### `MISSING_PERMISSION`: needs the "storage" permission

Your code calls a browser API that needs a permission you have not declared. Add the permission named in the message to `permissions` in `extkit.config.ts`, or run `bunx extkit audit --fix`. Without it the call fails in the browser with no message. [Manifest & Permissions](/guide/essentials/manifest-and-permissions) explains each permission.

### `Content script "…" is missing matches`

A content script has to say which pages it runs on:

```ts
export default defineContentScript({
  matches: ["https://example.com/*"],
  main() { /* … */ },
});
```

Use `["<all_urls>"]` only if you really mean every page. Stores ask you to justify it.

### A warning such as `MAYBE_MISSING_PERMISSION`

Warnings do not stop the build. The message says what is affected and what to do. To silence one you have decided is fine, add its code to `checks: { ignore: ["CODE"] }` in `extkit.config.ts`. [Finding Codes](/guide/essentials/finding-codes) lists them all.

## The extension does not show up or does not work

### `bun run dev` opens no browser

It opens one only with `--open`, and the scaffolded `dev` script already has it. If Chrome could not be found, run `bunx extkit doctor`: it reports what is missing. You can point to your own browser with `bunx extkit dev --open --chromium-binary "/path/to/chrome"` (`--gecko-binary` for Firefox).

### The browser opens and closes at once, or the extension is not loaded

`bun run dev` then prints `The browser quit as soon as it started`, or `Firefox did not accept the extension`. The browser's own output is thrown away by default. Run `EXTKIT_DEBUG=1 bun run dev` and read `.extkit/browser.log` in your project: it holds what the browser said. Two common reasons are a machine with no screen (set `MOZ_HEADLESS=1` for Firefox) and a leftover browser still running from an earlier session (close it, then run again). You can always load `.extension/<browser>-mv3` by hand: see the steps above.

### Chrome says "Manifest file is missing or unreadable"

You chose the wrong folder in **Load unpacked**. Choose the build folder, `.extension/chrome-mv3`, not the project folder. If it does not exist yet, run `bun run build` first.

### The popup is blank

Right-click inside the popup, choose **Inspect**, and read the **Console** tab. A red error there is almost always the reason, usually a mistake in `main.ts` or an element id that does not exist in the HTML.

### My content script does nothing

Check these in order:

1. **Does the address match?** `https://example.com/*` matches `https://example.com/page` but not `http://example.com` (no `s`) and not `https://www.example.com`. Write `https://*.example.com/*` for subdomains.
2. **Did you refresh the page?** A page that was open before you saved the script does not get it until it reloads.
3. **Is it a page Chrome does not allow?** Extensions cannot run on `chrome://` pages, the Chrome Web Store, or other extensions' pages.
4. **Is there an error?** Open DevTools on the page itself (not on the popup) and read its console.

### The background code does not seem to run

Chrome stops an idle background worker and starts it again when something happens, so a value kept in a variable is lost. Keep what must last in `chrome.storage`. Its console is under `chrome://extensions`: click the **service worker** link on your extension's card.

### I changed a file and nothing changed

Look at the terminal running `bun run dev`: a code mistake (`Bundle failed`) stops the update, and the message is there. If the build is fine, a content script still needs a page refresh. If you loaded `.extension/chrome-mv3` by hand rather than with `bun run dev`, click the reload arrow on the extension's card in `chrome://extensions`.

## The extension works in Chrome but not in Firefox or Safari

Build for that browser and test it there: `bunx extkit build -b firefox`. Some APIs exist in only one browser; `bunx extkit audit` flags the ones it knows, and [Target Browsers](/guide/essentials/target-browsers) explains the differences. Safari needs macOS and Xcode: see [Safari](/guide/essentials/safari).

## Before you publish

Run `bunx extkit audit` and fix every `error`. It checks the problems that get an upload rejected: unused permissions, missing descriptions, remote code, over-wide content-script matches. Then `bunx extkit pack` makes the zip. See [Publishing](/guide/essentials/publishing).

## Still stuck

Search the [FAQ](/guide/faq), then open an issue or discussion at <https://github.com/UnarchiveTech/ExtKitJS>. Include the command you ran, the full message, and the output of `bunx extkit doctor`.
