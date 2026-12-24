---
description: "A step-by-step tutorial: build a small extension with ExtKitJS, run it in a browser with live reload, and pack it for a store."
---

# Your First Extension

This tutorial takes about 15 minutes. You will change a popup, add a script that runs on a web page, and learn what a permission is. You write every line yourself; nothing here needs an AI tool.

You need [Bun](https://bun.sh) and Chrome. If you have not created a project yet, do [Quickstart](/guide/installation) steps 1 and 2 first.

## The pieces of an extension

A browser extension is a few small programs that the browser runs in different places:

| Piece | Where it runs | What it is for |
| :--- | :--- | :--- |
| **Popup** | A small window that opens when you click the toolbar icon | A button, a form, a list: your own mini web page |
| **Content script** | Inside a web page you visit | Reading or changing that page |
| **Background** | Behind the scenes, with no window | Reacting to browser events, even when no page is open |

In ExtKitJS each piece is a file in the `entrypoints/` folder. The file name tells the tool what kind of piece it is. That is the whole idea; the rest is regular web code.

## 1. Run it

Inside your project:

```bash
bun install
bun run dev
```

Chrome opens with your extension already loaded. Click the puzzle-piece icon in the toolbar, then your extension. The popup says "Hello from extkit!". Leave `bun run dev` running: it rebuilds when you save.

If no browser opens, see [Troubleshooting](/guide/troubleshooting).

## 2. Change the popup

The popup is `entrypoints/popup/index.html` plus `entrypoints/popup/main.ts`. Replace the two files with a button that counts clicks.

`entrypoints/popup/index.html`

```html
<!doctype html>
<html>
  <body>
    <h1 id="title"></h1>
    <button id="count">Clicked 0 times</button>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`entrypoints/popup/main.ts`

```ts
import { i18n } from "#imports";

document.getElementById("title")!.textContent = i18n.t("hello");

const button = document.getElementById("count")!;
let clicks = 0;

chrome.storage.local.get("clicks").then((saved) => {
  clicks = saved.clicks ?? 0;
  button.textContent = `Clicked ${clicks} times`;
});

button.addEventListener("click", () => {
  clicks += 1;
  button.textContent = `Clicked ${clicks} times`;
  chrome.storage.local.set({ clicks });
});
```

Save both files and open the popup again. The popup is a normal web page, so anything you know from the web works in it. `chrome.storage` is the extension's own small database: the count survives closing the popup.

## 3. Meet a permission

Look at the terminal where `bun run dev` is running. It reports an error like this:

```text
error MISSING_PERMISSION (entrypoints/popup/main.ts): `chrome.storage.local.get` at entrypoints/popup/main.ts:8 needs the "storage" permission, which is not in manifest.permissions; it fails at runtime without it.
```

This is deliberate. Chrome only lets an extension use `chrome.storage` if the extension has declared the `storage` permission, and the user sees the list of permissions when they install it. Without the declaration the call fails in the browser with no message. ExtKitJS reads your code and finds the missing declaration, so you learn about it now instead of from a bug report. (`bun run dev` reports it and keeps going; `bun run build` stops until you fix it.)

Fix it in `extkit.config.ts`:

```ts
permissions: ["storage"],
```

That line already exists in the file with an empty list, so change `[]` to `["storage"]`. Or let the tool do it:

```bash
bunx extkit audit --fix
```

Save, open the popup, click the button a few times, close and reopen it. The count stays.

Ask for the smallest set of permissions you need. Fewer permissions means a shorter store review and more users who click Install.

## 4. Change a web page

Create `entrypoints/highlight.content.ts`:

```ts
import { defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["https://example.com/*"],
  main() {
    document.body.style.border = "8px solid orange";
  },
});
```

The `.content.ts` in the name makes it a content script. `matches` says which pages it runs on. Without it the build stops, because a script that runs everywhere is almost never what you want.

Open <https://example.com> in a tab. It has an orange border. The script runs when a page loads, so a tab that was already open before you saved the file needs a refresh.

Edit the colour, save, and refresh the page. A content script lives inside the page, so it can read and change anything on it: add buttons, hide parts, read text. It cannot use most `chrome.*` APIs directly; for those, send a message to the background piece. See [Content Scripts](/guide/essentials/content-scripts).

## 5. Check the console

When something does not work, the first thing to look at is the console:

- **Popup:** right-click inside the popup, choose **Inspect**, open the **Console** tab.
- **Content script:** open DevTools on the web page (right-click, **Inspect**). Messages from your script appear in that page's console.
- **Background:** open `chrome://extensions`, find your extension and click the **service worker** link.

Add `console.log("here", someValue)` to your code and watch what prints. It is the quickest way to find out what your code is doing.

## 6. Build it for real

`bun run dev` makes a development build. A production build is:

```bash
bun run build
```

The result is in `.extension/chrome-mv3`. To try it as a user would: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose `.extension/chrome-mv3`.

Build for Firefox with `bunx extkit build -b firefox` (the output goes to `.extension/firefox-mv3`). Check your project for store-review problems with `bunx extkit audit`, and make the zip you upload to a store with `bunx extkit pack`.

## Where next

- [Entrypoints & Manifest](/guide/essentials/entrypoints): every kind of file you can put in `entrypoints/` (options page, side panel, new tab, and more).
- [Manifest & Permissions](/guide/essentials/manifest-and-permissions): what each permission means and what users see.
- [Content Scripts](/guide/essentials/content-scripts): add buttons and panels to a page without breaking its styles.
- [Frontend Frameworks](/guide/essentials/frontend-frameworks): the same project with React, Vue, Svelte or Solid.
- [Publishing](/guide/essentials/publishing): getting it into the Chrome Web Store and Firefox Add-ons.
- [Troubleshooting](/guide/troubleshooting): when something does not work.
