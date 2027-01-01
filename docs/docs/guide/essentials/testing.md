# Testing

extkit tests run on `bun test`. There are three levels. Use the cheapest one that can show the bug.

| Level | What it runs | Speed | Use it for |
| :--- | :--- | :--- | :--- |
| **Build** | A real build, no browser | Milliseconds to a second | The manifest, which files are emitted, the popup's HTML |
| **Fake browser** | Your code against an in-memory `chrome` | Milliseconds | Background logic: messages, storage, install and update handlers, worker restarts |
| **Real browser** | Your built extension in Chrome | Seconds | Content scripts on a real page, a popup that renders, the service worker |

`extkit test` runs `bun test` for you with the environment set up for the real-browser level. Plain `bun test` works for the first two.

```bash
bunx extkitjs test                     # runs bun test in this project
bunx extkitjs test --browser firefox   # which browser launchTestExtension() uses
bunx extkitjs test --chromium-binary "/path/to/chrome"
bunx extkitjs test test/popup.test.ts  # anything else goes to bun test
```

If the project has no test file, `extkit test` writes a starter at `test/extension.test.ts` that boots the extension.

## Build tests

`createExtensionTestContext()` builds the project and gives you the result:

```ts
import { expect, test } from "bun:test";
import { createExtensionTestContext } from "extkitjs/testing";

test("the Chrome build", async () => {
  const ctx = await createExtensionTestContext(process.cwd(), { browser: "chrome", manifestVersion: 3 });

  expect(ctx.manifest.manifest_version).toBe(3);
  expect(ctx.manifest.permissions).toContain("storage");
  expect(await ctx.getPopupHtml()).toContain("<div id=\"root\">");
  expect(await ctx.readOutput("background.js")).not.toContain("console.log");
  expect(ctx.build.findings).toEqual([]); // the build-time checks found nothing
});
```

`ctx.build` is the full build result, so you can also assert on `outputs`, `entrypoints` and `permissionSources`. Because a build runs the [build checks](/guide/essentials/build-checks), a test that builds fails when a permission is missing, as the real build would. Use this level to guard things that break silently, such as a permission dropped by a refactor, or a content script match that widened.

## Fake browser tests

`fakeBrowser` is an in-memory stand-in for `chrome` and `browser`. It is the same implementation as the stand-in that [`extkit preview --fake-api`](#previewing-the-pages-without-an-extension) gives preview pages, so the two answer alike. It has `runtime` (messages, `onInstalled`, `connect` ports), `i18n`, `storage` (`local`, `sync` with Chrome's quotas, `session`, read-only `managed`, `onChanged`), `tabs`, `windows`, `action`, `alarms`, `permissions`, `notifications`, `contextMenus`, `commands`, `management`, `identity`, `idle` and `sidePanel`. Like a browser it copies values when you write and when you read (a test cannot pass by sharing an object with the code under test), `get` takes an object of defaults, and an error rejects the Promise or sets `runtime.lastError` in a callback. Anything else (`scripting`, `cookies`, …) warns once and answers `undefined` instead of throwing. Put it on the global before you load your code:

Write the code under test so it receives the API instead of reaching for the global. Then a test can hand it the fake:

```ts
// src/background-logic.ts
export function registerListeners(api: typeof chrome) {
  api.runtime.onInstalled.addListener(async () => {
    const { installs = 0 } = await api.storage.local.get("installs");
    await api.storage.local.set({ installs: Number(installs) + 1 });
  });
}

// entrypoints/background.ts calls registerListeners(chrome).
```

```ts
import { beforeEach, expect, test } from "bun:test";
import { fakeBrowser } from "extkitjs/testing";
import { registerListeners } from "../src/background-logic";

beforeEach(() => fakeBrowser.reset());

test("counts installs", async () => {
  registerListeners(fakeBrowser as never);

  fakeBrowser.simulateInstalled({ reason: "install" });
  await Bun.sleep(0); // the listener is async

  expect((await fakeBrowser.storage.local.get("installs")).installs).toBe(1);
});
```

What you can do with it:

| | |
| :--- | :--- |
| `fakeBrowser.reset()` | Start every test from a clean browser. The objects stay the same ones, so a handle you saved before (`const { local } = fakeBrowser.storage`) reads the new, empty data |
| `fakeBrowser.calls` | Every call made through the fake, newest last: `{ api: "storage.local.set", args, at }` |
| `fakeBrowser.simulateInstalled({ reason: "update", previousVersion: "1.0.0" })` | Fire `runtime.onInstalled`, to test a migration |
| `fakeBrowser.restartServiceWorker(setup?)` | Drop every in-memory listener, keep `storage`, then run `setup` again |
| `createFakeBrowserApi(extensionId?)` | A separate instance, if you want two at once |
| `createFakeStorage()` | One storage area on its own |

`restartServiceWorker` is the one worth using. An MV3 worker is stopped when idle and started again by an event, losing every variable. Code that keeps state in a module variable works in a unit test and fails in a browser. Restart the fake and check that your handlers still work:

```ts
await fakeBrowser.restartServiceWorker((api) => registerListeners(api));
```

The fake does not check permissions, so it lets you call an API you did not declare. The [build checks](/guide/essentials/build-checks) catch that case, so use both.

### Importing an entrypoint in a test

`defineBackground`, `defineContentScript` and `defineUnlistedScript` run `main()` when the file loads in the extension. Under a test runner (`NODE_ENV=test`, which Bun, Vitest and Jest set) they only return the definition, as in WXT, so a test can import an entrypoint file and call `main()` itself with a fake `browser`:

```ts
import definition from "../entrypoints/page.content";
test("marks the page", () => {
  definition.main(fakeContext);
});
```

## Real browser tests

`launchTestExtension()` builds the project, starts Chrome (or Firefox) with it loaded, and gives you handles to its pages and service worker. It opens a real browser window, so it needs Chrome or Firefox installed. `extkit install-browser chrome` downloads one just for extkit. See [choosing which browser runs](/guide/essentials/dev-and-testing#choosing-which-browser-binary-runs).

```ts
import { expect, test } from "bun:test";
import { launchTestExtension } from "extkitjs";

test("the popup renders and the worker answers", async () => {
  const ext = await launchTestExtension();
  try {
    const popup = await ext.openPage("popup"); // popup, options, sidepanel, newtab, devtools, sandbox, or a URL
    expect(await popup.evaluate(() => document.title)).toBe("My Extension");

    const name = await ext.serviceWorker.evaluate(() => chrome.runtime.getManifest().name);
    expect(name).toBe("My Extension");

    await popup.close();
  } finally {
    await ext.close(); // always close, or the browser stays open
  }
}, 60_000);
```

Give the test a timeout of 30 seconds or more: it builds and starts a browser.

To test a content script, open a page it matches and wait for it:

```ts
const page = await ext.openPage("http://localhost:4000/");
await ext.waitForContentScript(page, "#my-widget"); // throws if it does not appear in 5 seconds
```

The second argument is a CSS selector, or the name of a global your script sets. With no second argument it waits for a Shadow DOM UI made by `createShadowRootUi`, or for `data-extkit-loaded` on `<html>`. The third argument is the timeout in milliseconds. A page like `http://localhost:4000/` is a small `Bun.serve` you start in the test. Content script matches need a real URL; `about:blank` does not match.

Things to know:

- Every `launchTestExtension` starts from a throwaway browser profile (removed when `ext.close()` runs), so a test never sees the storage, logins or service worker of an earlier run. The profile `extkit dev` keeps in `.extkit/` is not used.
- `evaluate` returns the same data in both browsers: strings, numbers (also `NaN`, `Infinity`, `-0`), booleans, `null`, `undefined`, `bigint`, arrays and objects, nested. Beyond JSON the browsers differ: Chrome sends `Date`, `Map`, `Set`, `RegExp` and errors as `{}`, and Firefox sends them as the real thing (and a value that contains itself, which Chrome refuses); a function or symbol comes back as `"[function]"` / `"[symbol]"` in Firefox and as `{}` or an error in Chrome. Return JSON-shaped data from `evaluate` when a test runs in both.
- The functions you pass to `evaluate` run in the browser, not in your test. They cannot use variables from the test, so pass values as extra arguments: `page.evaluate((x) => x * 2, 21)`.
- `ext.extensionId`, `ext.outDir` and `ext.debugPort` are on the handle. `debugPort` is a Chrome DevTools Protocol port, if you need to drive the browser yourself.
- Tests that open a browser are slow. Keep them to a few that show the extension works as a whole, and cover the logic with the fake browser.
- For Firefox, use `extkit test --browser firefox` or set `EXTKIT_TEST_BROWSER=firefox`.
- **Options:** `launchTestExtension({ headless: true })` (or `EXTKIT_TEST_HEADLESS=1`) runs without a window; `windowSize: { width, height }` sets the first window, for layout tests; `outDir` tests a folder that is already built instead of building the project.
- **Test the build that ships.** If another tool makes the build you publish (a WXT or Plasmo output), pass it: `launchTestExtension({ outDir: ".output/chrome-mv3" })`. The folder is copied to a throwaway one first, so the test's helper page and the browser never touch what you ship. `browser` says which browser the build is for.
- **`openPage`** takes a shorthand (`"popup"`), a full address, or a path inside the extension (`"popup/index.html"`). A path that is not in the build is an error that lists the pages there are, not a blank page.

### Acting on a page

The pages `openPage` gives back can be driven without writing browser code. They work the same in Chrome and Firefox:

```ts
const page = await ext.openPage("popup");
await page.fill({ label: "Your name" }, "Ada");                      // fires the page's input and change handlers
await page.select({ label: "Favourite colour" }, "Green");
await page.check({ label: "I agree" });
await page.click({ role: "button", name: "Save" });
expect(await page.text("#status")).toBe("Saved Ada");
await page.press("Enter", { label: "Your name" });                  // Enter in a field submits its form
await page.waitFor({ text: "Done" });                                // or { state: "hidden" } to wait for it to go away
await page.waitFor("#panel", { state: "stable" });                   // a slide-in or a scroll has finished: it holds still and is in view
await page.click({ text: "Row 2" }, { button: "right" });            // the context menu: a real click with the right button
await page.waitForFunction(() => document.querySelectorAll("li").length >= 3); // run again until it is truthy; gives the value
```

A target is a CSS selector, or what a person sees: `{ label }` (a `<label>`, `aria-label` or `aria-labelledby`), `{ text }` (the innermost element that shows it), `{ role, name }` (an explicit role or the one the tag implies: `button`, `link`, `textbox`, `checkbox`, `radio`, `combobox`, `heading`, ...), and `{ testId }` (`data-testid`). Text and label match a part of the text, ignoring case; add `exact: true` for the whole text. Only visible elements match unless the target says `hidden: true`. `click`, `fill`, `select`, `check` and `press` wait up to `timeoutMs` (default 4,000 ms) for the element to be there and enabled, and the error says what was looked for: `No visible element matched {"role":"button","name":"Save"} within 4000 ms`. Also `find` (is there one now), `count`, `text` and `value`. `evaluate` is still there for anything else.

These are DOM events sent from inside the page, not a real mouse and keyboard: a click runs the page's click handlers and its default action, but is not a trusted user gesture (use `evaluateWithUserGesture` for what needs one, as `ext.permissions` does).

#### Narrowing a target, frames and shadow roots

`name`, `text`, `label` and `hasText` take a string or a RegExp (`name: /delete/i`). A target that finds **more than one element** is an error that lists them, so a test never acts on the wrong one by accident; choose with `nth`, narrow with `within` or `hasText`:

A `role` target works like Playwright's `getByRole`: it uses the implicit roles of the elements (`<input type=search>` is a `searchbox`, a named `<section>` a `region`, a `<fieldset>` a `group`), leaves out elements that are not visible or are inside `aria-hidden="true"` (add `hidden: true` to include them), and takes the accessible name from `aria-label`, a label, the content (without `aria-hidden` parts) and `title` last. `toBeChecked` and `check` also work on `role="switch"` and other roles with `aria-checked`.

```ts
await page.click({ role: "button", name: "Delete", nth: 1 });                          // the second; -1 or "last" is the last, 0 or "first" the first
await page.click({ role: "button", name: "Delete", within: { css: "li", hasText: "Alpha" } }); // inside the row that says Alpha
await page.count({ css: "li.row", hasText: /beta/i });                                  // rows whose text matches (the outer element, unlike `text`)
```

`count`, `find` and `waitFor` do not mind several matches. Open shadow roots are searched without asking; closed ones need `pierce: true` (see below). `page.frame("iframe#panel")` gives the same actions for a same-origin iframe (an extension's own frame, a `srcdoc`), with real clicks and `boundingBox` in the page's coordinates; call `.frame(...)` on the result for a frame inside it. A frame from another origin cannot be reached.

#### Moving a page, and listening to it

```ts
await page.reload();                         // resolves once the new document has loaded
await page.goto("options");                  // an address, or a page of the extension (`popup`, `options`, `options/index.html`)
await page.goBack();  await page.goForward();
await page.waitForURL(/options\/index\.html$/);   // a string (the whole address), a RegExp or a function
await page.waitForFunction((p: string) => document.body.dataset.id?.startsWith(p), { args: ["job-"], timeoutMs: 8000 }); // a throw counts as "not yet"
await page.currentUrl();                     // `page.url` is where it was opened

const off = page.on("console", (m) => console.log(m.type, m.text));   // log, info, warn, error, debug
page.on("pageerror", (e) => errors.push(e.message));                   // uncaught errors and unhandled rejections
```

`page.on` is polled from the page every 100 ms and sees what happens after the first listener is added; a page that was reloaded is watched again from the next poll, so give it a moment before you log. It works the same on extension pages and web pages in both browsers. `launchTestExtension({ chromiumArgs: ["--no-sandbox"] })` adds flags to Chrome; when Chrome does not start, the error now includes what it wrote to its error output.

#### Assertions that retry

`page.expect(target)` looks again every 50 ms until the assertion holds or the time (default 4000 ms, `{ timeoutMs }`) is up, so a test needs no polling loops:

```ts
await page.expect({ role: "button", name: "Delete" }).toHaveCount(2);
await page.expect("#status").toHaveText("Saved");              // the whole text, whitespace tidied; or a RegExp
await page.expect("#status").toContainText(/saved/i);
await page.expect("#name").toHaveValue("Ada");
await page.expect("#menu").toHaveAttribute("aria-expanded", "true");   // without a value: the attribute is there
await page.expect("#name").toBeFocused();
await page.expect("#save").toBeEnabled();                       // toBeDisabled, toBeChecked(false), toBeVisible, toBeHidden
await page.expect("#spinner").not.toBeVisible();                // .not asks for the opposite, also retried
await page.expect("li").toHaveText(["A", /^B/]);                // several elements: exactly these texts, in order
```

Like the actions, an assertion about one element on a target that finds several is an error (use `nth`); `toHaveCount` and a list of texts are for several. A failure says what was expected and what was seen last.

#### Tabs the extension opens, site access and the clipboard

```ts
const guide = await ext.waitForPage(() => options.click({ text: "Open the guide" }));   // a tab or window the extension opens, once it has loaded
await guide.expect("h1").toHaveText("Welcome");                                          // it has everything a page from openPage has
await ext.pages();                                                                        // [{ url }] for every open tab (the test's helper page left out)
await ext.waitForPage(() => ..., { url: /guide/ });                                       // when the action opens several, pick by address

await ext.clipboard.write("copied by the test");                                          // the real clipboard: it replaces what you had on it
expect(await ext.clipboard.read()).toBe("copied by the test");                            // Firefox refuses the page's own readText(); this pastes like a person
```

`waitForPage` fails with the addresses it saw when none matched. A trace does not cover pages it adopts. The clipboard needs `clipboardRead` / `clipboardWrite` in the manifest, and the test uses the machine's real clipboard.

For a test that needs website access, `launchTestExtension({ grantHostPermissions: true })` (Chrome) moves `optional_host_permissions` and host patterns in `optional_permissions` to `host_permissions` on a throwaway copy of the build, so Chrome grants them at install and there is no prompt to answer. They are then required, so `ext.permissions.revoke` cannot take them away; the project's own build is not changed. Firefox grants a host permission only on request: use `ext.permissions.grant`.

### Resizing and screenshots

```ts
await page.setViewportSize(360, 640);                       // innerWidth x innerHeight of the page is now 360x640
const png = await page.screenshot();                        // a PNG (Uint8Array) of what is on screen
await page.screenshot({ fullPage: true, path: "popup.png" }); // the whole document, also written to a file
```

Both work in Chrome and Firefox, headless or not. In Chrome the size is emulated, so it can be any size and only that page changes. Firefox will not resize an extension page's viewport, so `setViewportSize` resizes its window, which changes every page in it, and a window cannot be made narrower than about 500 pixels: a narrower size throws an error that says so instead of giving a different size. The image has more pixels than the size you set on a screen with a pixel ratio above 1.

### Real mouse and keyboard

`click` and `press` above run in the page, which is fast and steady but is not what a person does: a button that something covers still gets the click. For those cases use the browser's own pointer and keys, the same in Chrome and Firefox:

```ts
await page.click({ role: "button", name: "Save" }, { real: true }); // the pointer moves to its centre and presses
await page.hover({ text: "Menu" });                                    // :hover, mouseover, tooltips
const box = await page.boundingBox("#canvas");                         // x, y, width, height in CSS pixels
await page.mouse.click(box.x + 10, box.y + 10, { clickCount: 2 });     // double click; { button: "right" } for the context menu
await page.mouse.move(10, 10); await page.mouse.down(); await page.mouse.move(200, 80, { steps: 8 }); await page.mouse.up(); // drag
await page.mouse.wheel(0, 400);
await page.keyboard.type("Ada");                                       // keydown, input and keyup for each character
await page.keyboard.press("ControlOrMeta+A");                          // select all, whatever the system
await page.keyboard.press("Enter");
```

A real click first waits, up to the action's timeout, for the element to stop moving (a smooth scroll, a transition) and for nothing to cover it. If something still covers it then, that is an error that names what covers it (`at its centre there is <div#overlay> "overlay"`), not a click that lands on the cover. A key is a name (`Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, the arrows, `Home`, `End`, `PageUp`, `PageDown`, `F1` to `F12`, `Insert`, `ContextMenu` (Chrome only)) or one character; `Control`, `Shift`, `Alt`, `Meta` and `ControlOrMeta` can go in front with `+`. Firefox on a Mac ignores `Control+A`, so use `ControlOrMeta` for shortcuts.

`page.focus(target)` moves the focus to an element, so the next `keyboard.press` goes there. `page.fill` makes the page fire `input` and `change` itself, so `event.isTrusted` is false; `page.fill(target, text, { real: true })` focuses the field, selects its text and types `text` with the browser's keyboard (trusted events, key by key). In Chrome the pages share one window, as tabs do for a person, so `tabs.query({ currentWindow: true })` sees them all. The tab behind is hidden to the browser (no animation frames, throttled timers), so extkit brings a page to the front whenever the test uses it (`evaluate`, an action, the keyboard or the mouse). `await page.bringToFront()` does it by hand. In Firefox the protocol cannot activate an extension page (it is in a privileged scope), so extkit selects its tab from the browser's own context, finding it by a `window.name` it sets for that moment.

Firefox opens the sidebar of an extension with a `sidebar_action` as it installs it. `launchTestExtension({ closeSidebar: true })` closes it at launch, so that page does not write to storage while a test runs.

Browsers that a test starts do not outlive it: they are stopped when `close()` runs, when a launch fails, and when the test process exits or is stopped with Ctrl-C or `kill` (a `kill -9` of the process itself cannot be caught, and leaves them).

### Many test files at once: `extkit test --parallel`

`extkit test --parallel` runs every test file as its own `bun test` process, several at once: half the CPUs, at most 4 (`--jobs N` or `EXTKIT_TEST_JOBS` set the most), and a new file starts only while the machine is not busy (the one-minute load average per CPU under 0.85), so a shared runner or a second suite gets fewer browsers instead of launches that time out. One file always runs. The library form is `runTestFiles({ root, files, extra, max, serial, failed, skipUnchanged })` from `extkitjs`.

```bash
extkit test --parallel                                    # every test file of the project
extkit test --parallel test/e2e --serial clipboard        # a folder; files that match never run together (they share the clipboard)
extkit test --parallel -- --timeout 120000 -t "^login"    # the words after -- go to every bun test
extkit test --failed                                      # only the files that failed in the last parallel run
extkit test --changed                                     # skip the files that passed when nothing in the project has changed since
```

```bash
extkit test --parallel --browsers chrome,firefox --retry 1   # each file once per browser, one limit for all, failed ones again alone
extkit test --changed --browsers chrome,firefox --fingerprint .output --fingerprint-env MY_FLAG
```

`--file-timeout SECONDS` stops a file that runs longer (the test process is asked to stop, so its browsers are stopped with it, and killed 5 s later if it does not) and counts it as failed, so a browser that stops answering cannot hold the whole run. `--load-limit N` sets the load per CPU under which a new file may start (default 0.85); `--load-limit 0` turns the check off and runs `--jobs` files at once whatever else the machine is doing. The same two are `fileTimeoutMs` and `loadLimit` on `runTestFiles`.

`--browsers` runs every file once per browser (`EXTKIT_TEST_BROWSER` is set for each), under the one limit of files at once, and each file-and-browser pair has its own result (`test/a.test.ts [firefox]`), so a pass in Chrome never skips Firefox. `--retry N` runs the files that failed again, alone, up to N times, and only the last result counts. `--label NAME` is added to the key of every result, for runs that differ in a way the project cannot show. For `--changed`, the values of `EXTKIT_CHROMIUM_BINARY`, `EXTKIT_GECKO_BINARY` and `EXTKIT_SAFARI_BINARY` are part of the fingerprint, `--fingerprint-env NAME` adds more, and `--fingerprint DIR` counts a folder that is left out by default (`.output`, `dist`), so a different build of the same sources is noticed. Leave a folder out if your tests write into it, or every run will look changed.

`--serial` takes a part of the path or a glob and can be repeated. The result of each file is kept in `.extkit/test-runs.json`. `--changed` is coarse on purpose: it hashes every file of the project except `node_modules`, `dist`, `.extkit`, `.git` and the like, so any change to any file runs everything again, and it never skips a file because of a guess about what it imports.

### Narrow widths in Firefox

A Firefox window cannot be made narrower than about 500 pixels. `page.setViewportSize(360, 640)` therefore fixes the size of the element that shows the page (from the browser's own context), and the page reports 360x640 as its viewport, with or without `closeSidebar`. A later call with a width of 500 or more sets the window again and takes the fixed size away.

Browsers that share a display share its clipboard and focus, so tests run in parallel on one Linux machine can read what another test copied. `launchTestExtension({ isolatedDisplay: true })` starts that browser on a virtual display of its own (Xvfb, `apt install xvfb`; `{ size: "1920x1080" }` sets the screen, default 1280x1024) and stops it with the browser. It is for runs with a window: with `headless` there is no display to share. Other systems say it needs Linux.

### Choosing files, the colour scheme and downloads

```ts
await page.setInputFiles({ label: "Import" }, ["data/a.csv", "data/b.csv"]); // the input may be hidden; the files must exist
await page.setColorScheme("dark");                    // Chrome, at any time; "system" goes back to the system's
const dark = await launchTestExtension({ colorScheme: "dark" }); // both browsers, from the start
const file = await ext.waitForDownload(() => page.click({ text: "Export" }, { real: true }));
expect(await Bun.file(file.path).text()).toContain("id,name"); // file.name, file.path, file.size; ext.downloadDir is removed with the test
```

Firefox shows a Save As dialog for `downloads.download({ saveAs: true })`, and nothing can answer it. In a test, the extension's pages (and, while `waitForDownload` waits, its background) call `downloads.download` without `saveAs`, so the file goes to `ext.downloadDir`. In Chrome the browser's download switch names a file after its address (a uuid for a blob), so when the extension called `downloads.download` with a `filename` during the wait, the saved file is renamed to it (its last path part; not when a file of that name exists already).

- **Reduced motion and forced colours.** `launchTestExtension({ reducedMotion: "reduce" })` sets `prefers-reduced-motion` from the start in both browsers; `page.setReducedMotion("reduce" | "no-preference" | "system")` changes it at any time in Chrome. `page.setForcedColors("active" | "none" | "system")` is Chrome only (Firefox cannot be made to report forced colours and says so). Several settings can be combined: each call keeps the others.
- **Files.** In Chrome the browser is handed the paths, as the file dialog would. Firefox does not allow that on an extension page, so the page is given files built from the same bytes: name, type, size and content are the same, so keep test files small.
- **Colour scheme.** Chrome changes it per page at any time. Firefox sets it for the whole browser when it starts, so there `setColorScheme` works only with the value you launched with, and says so otherwise.
- **Downloads.** Both browsers save into `ext.downloadDir` without asking. Start the download with `click(target, { real: true })`: a browser ignores a download that no user action started, and `el.click()` is not one.

### Running a script before the page's own

`ext.addInitScript` runs a script in every page opened from then on, before any script of the page: to fake `Date`, set a flag, stub `fetch`, or read what a page does while it loads.

```ts
await ext.addInitScript((id: string, now: number) => {
  (window as any).__testId = id;
  Date.now = () => now;                       // the page's first line already sees both
}, "run-7", 1_700_000_000_000);
const page = await ext.openPage("popup");     // pages opened before the call are not changed
await ext.addInitScript(`window.flag = true`);  // a string is run as it is; scripts run in the order they were added
await ext.clearInitScripts();                 // pages opened after this are as they were
```

It works on extension pages and web pages in Chrome and Firefox. It does not reach content scripts or the extension's background. In Firefox the extension's pages load the script as a file of the build, written when you call `addInitScript` and removed when the test closes. Arguments go through JSON, so pass values, not functions.

### A fake clock

`ext.installClock()` puts a fake clock in every page opened afterwards, so a countdown, a debounce or a retry that waits a minute takes no time. `Date`, `setTimeout`, `setInterval`, `requestAnimationFrame` and `performance.now` follow a time the test moves:

```ts
await ext.installClock({ now: Date.UTC(2026, 0, 1), run: false }); // before the page is opened
const page = await ext.openPage("popup");
await page.clock.tick(60_000);   // a minute passes; timers that fall due run in order, each at its own time
await page.clock.now();          // 1767225660000
await page.clock.pending();      // how many timers wait
```

Without `run: false` time moves at the real speed from `now` and `tick` jumps ahead; `page.clock.pause()` and `resume()` switch that, and `page.clock.set(time)` changes what `Date` says without running timers. It is an init script (see above), so it works in Chrome and Firefox on extension pages and web pages, `ext.clearInitScripts()` removes it for pages opened later, and a page opened without it throws a clear error from `page.clock`. Limits: the extension's background and content scripts are not covered; a string passed to `setTimeout` is refused; the page must be opened after `installClock`.

### Raw Chrome commands

For what the helpers do not cover, `page.cdp` sends any [DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/) command on the page and listens to its events:

```ts
await page.cdp.send("Emulation.setGeolocationOverride", { latitude: 52.5, longitude: 13.4, accuracy: 10 });
await page.cdp.send("Network.enable");
const off = page.cdp.on("Network.requestWillBeSent", (p) => console.log(p.request.url));
// ... later
off();
```

The connection stays open until the page closes, so a domain you enable and an emulation you set stay in force. It is Chrome only: in Firefox `page.cdp` throws and says so (use `evaluate`, or the BiDi tools of `extkitjs/puppeteer`). A command Chrome does not know rejects with Chrome's own error.

### Closed shadow roots

A content script often mounts its UI in `attachShadow({ mode: "closed" })`, which the page's own JavaScript cannot reach. Add `pierce: true` to a target and the browser's debugging protocol finds the roots (nested ones too), so `find`, `count`, `waitFor`, `text`, `boundingBox`, `hover`, `fill` and `click` (also with `real: true`) work inside them, in Chrome and Firefox:

```ts
await page.waitFor({ role: "button", name: "Fill", pierce: true });
await page.click({ role: "button", name: "Fill", pierce: true }, { real: true });
await page.click({ css: 'button[title="Fill"]', pierce: true }); // `css` takes a selector and can be combined with the other fields
```

The roots are looked for again at every try, so a UI that mounts a moment after the page loads is found. Only the page's own frame is searched.

### Stopping the background

`ext.stopBackground()` stops the extension's background as the browser does when it has been idle, and resolves once it has stopped (if it is asleep already, that is the state asked for, and it resolves at once). The next message to the extension, or the next `ext.serviceWorker.evaluate`, starts it again, so a test can check that what the extension saved survives:

```ts
await ext.serviceWorker.evaluate(() => chrome.storage.local.set({ draft: "kept" }));
await ext.stopBackground();
expect(await ext.serviceWorker.evaluate("chrome.storage.local.get('draft').then((s) => s.draft)")).toBe("kept");
```

Chrome stops the MV3 service worker. Firefox stops the background page: it asks Firefox's own context to do it (through the test's local debugging connection, which extkit's Firefox already allows to reach privileged APIs; see the threat model), and asks again while Firefox considers the background busy. `killServiceWorker()` stays Chrome only.

### Traces of failures

A failure that only happens on a CI machine is hard to read from its error alone. With `trace` on, the test records what its pages log and request, and `withTrace` saves it, with a screenshot and the HTML of every open page, when the test fails:

```ts
const ext = await launchTestExtension({ trace: true });        // or EXTKIT_TRACE=1; { dir } or EXTKIT_TRACE_DIR says where (default .extkit/traces)
try {
  await ext.withTrace("popup shows the total", async () => {   // saves a trace if this throws, and adds its folder to the error
    const page = await ext.openPage("popup");
    expect(await page.text("#total")).toBe("3");
  });
} finally {
  await ext.close();
}
```

`ext.saveTrace(name?)` saves one at any moment and gives the folder. It holds `report.md` (read this first: the error, the pages, the errors and warnings, the requests that failed), `console.json` and `network.json` (everything recorded, with times), and for each page `page-1.png` and `page-1.html`. On CI, upload the folder as an artifact.

- Only the pages `openPage` opened are recorded, not the extension's background. In Chrome the console, uncaught errors and every request of the pages are recorded from the first byte. In Firefox the browser reports nothing about an extension page, so the build's HTML pages get a small script first (removed again when the test closes) that records the console, uncaught errors and `fetch` / `XMLHttpRequest` calls; requests for images, scripts and styles are not in that list. Pages that are not the extension's are recorded by the browser in both.
- The screenshots and HTML are saved even when `trace` is off; the console and network files are then empty.
- No video is recorded.

### Running code in the background

In Firefox, `launchTestExtension` returns only after the debugging session, the extension's address and (when the manifest has `background.scripts` or `background.page`) the background page are up, so the first call of a test needs no wait.

`ext.serviceWorker.evaluate(fn, ...args)` runs a function in the extension's background: the service worker in Chrome, the background page in Firefox. It sees the background's own variables and functions, and what it returns comes back as data:

```ts
await ext.serviceWorker.evaluate(() => chrome.runtime.getManifest().name);
await ext.serviceWorker.evaluate((a, b) => counter + a + b, 1, 2);     // `counter` is a variable of the background
await ext.serviceWorker.evaluate(async () => { await chrome.storage.local.set({ k: 1 }); return chrome.storage.local.get(); });
```

In Firefox, BiDi cannot run code in the background itself, so the function runs in the test's extension page with the background's window in scope (`runtime.getBackgroundPage()`): a bare name is the background's own (`counter`, `chrome`, a function it defined), and an assignment to one it has changes it. The extension page's policy forbids `eval`, so this is done with a `with` block in the one expression the test sends, which is why the function must not be in strict mode (a function written in a test file is not: it is sent as text). Differences from a real service worker: Firefox runs `background.scripts` as a page (it has a DOM and `window`), and an event page that Firefox has unloaded starts again when the test asks for it, with its variables back at their start. A manifest with only `background.service_worker` has no background page in Firefox, and the call fails with a message that says so.

### Mocking the network

`ext.route` answers the requests a page makes with something the test chose, so a test needs no server and no internet:

```ts
await ext.route("https://api.example.com/user", { json: { name: "Ada" } });                         // a canned answer
await ext.route({ url: "https://api.example.com/*", method: "POST" }, (request) => ({ status: 201, json: { received: request.postData } }));
await ext.route(/\/ads\//, "abort");                                                                   // fails like a dead network
await ext.route("https://cdn.example.com/*", "continue");                                            // goes to the real network
const login = await ext.route("https://api.example.com/login", { status: 401 });
expect(login.requests).toHaveLength(1);                                                             // what it answered
login.unroute();                                                                                    // or: await ext.unrouteAll()
```

Firefox does not report requests for the extension's own files (`moz-extension://...`, such as its script chunks) to the protocol, so a route cannot watch them (`route.requests` stays empty) and a function cannot answer each request. Chrome sees them. What Firefox can do is answer with a fixed file: a route that names the extension (`moz-extension://*/chunks/*.js`, or a RegExp such as `/chunks\/.*\.js$/`) replaces the matching files in the build folder until the route is removed, the test closes or the process exits. A `body`, `json` or `contentType` answer writes that content; `"abort"` or a `status` of 400 and up removes the file; `"continue"` and nothing leave it alone. Status and headers are not sent, a function handler is called once per matching file when the route is set (its `request.url` is the file's address), and only pages loaded after that see the change (`page.reload()`); a background script that is already running does not. A glob that names no file of the extension is an error. The copy of the file is kept in memory, so a `kill -9` of the test process can leave a replaced file in the build folder until the next build.

A pattern is a glob (`*` is any text, `/` included), a RegExp tested against the whole address, or `{ url, method }`. The newest route that matches answers; a handler that returns nothing hands the request to the route before it, and after the last one it goes to the network. An answer is `{ status, headers, json | body, contentType }` (`body` is text or bytes; with `json` the content type is set for you), `"continue"`, or `"abort"` / `{ abort: "reason" }`. A handler that throws fails the request and logs why. `route` resolves once requests are being intercepted, and a page opened after that is answered from its first request.

A handler sees `request.url`, `method`, `headers` and (Chrome) `postData`. The headers are the ones the request had when the browser stopped it: what the script set, plus `accept` and `user-agent`. The cookie, the referrer and the origin are added later by the network stack, so do not rely on seeing them: Chrome lists `cookie` in some versions and not in others, and Firefox lists it only for the background's `fetch` with `credentials: "include"` when the extension may read cookies (permission `cookies`). To check that an extension does not leak, assert on what it asked for: `request.credentials` (`"omit"` sends no cookies; Firefox background `fetch`) and `request.referrerPolicy` (`"no-referrer"`; Chrome, and Firefox background `fetch`), and `request.referrer` (Firefox background `fetch`).

```ts
const route = await ext.route("https://images.example.net/*", { contentType: "image/png", body: png });
// ... the extension fetches the image ...
expect(route.requests[0].credentials).toBe("omit");        // Firefox background fetch; undefined elsewhere, so guard it when the test runs in Chrome too
expect(route.requests[0].referrerPolicy).toBe("no-referrer");
```

A routed answer to a `fetch` has the request's address as its `response.url`, in both browsers.

What it reaches, by browser:

| | Pages (web and extension) | The extension's background |
|---|---|---|
| **Chrome** | yes (DevTools `Fetch`) | yes, the service worker: it has to be running when you set the route, or start after it; requests it makes in the first moments after it starts can slip through |
| **Firefox** | yes (WebDriver BiDi `network.addIntercept`) | **`fetch` calls only**: BiDi does not see the background, so while a route is set its `fetch` is replaced by one that asks the test (see below) |
| **Safari** | no | no |

Only `http` and `https` requests are intercepted; the extension's own files are not. `request.postData` (the body) is given in Chrome and not in Firefox. Answers carry `access-control-allow-origin: *` unless you set that header, so a mocked address does not fail on CORS for a reason a real test server would not have. 

**The Firefox background.** BiDi does not see requests of an extension's background page, so `ext.route` replaces the background's `fetch` with one that asks the test what to do with each http or https request (a round trip of about 40 ms), and puts the original back when the last route is removed or the test closes. It covers `fetch` calls made by the background's own code. It does not cover `XMLHttpRequest`, `WebSocket`, `EventSource`, scripts or images the background loads, or anything the browser requests itself; for those, point the extension at a local test server. The background has to be running: Firefox unloads an idle event page, and a page that starts again has its own `fetch`, which the test replaces again within about a second (a request in that second is not answered). The test keeps the page awake while a route is set. The messages that carry the requests are `runtime.sendMessage` calls to the test's own extension page, so an extension whose `onMessage` handler answers every message could answer one before the test does. An extension with no background page (`background.service_worker` alone, which Firefox does not run) has nothing to replace, and `ext.route` answers its pages only.

### Granting and revoking permissions

`ext.permissions` reads, grants and revokes the extension's optional permissions in the real browser (Chrome and Firefox):

```ts
await ext.permissions.grant({ permissions: ["alarms"] });          // listed in optional_permissions
expect(await ext.permissions.contains({ permissions: ["alarms"] })).toBe(true);
await ext.permissions.revoke({ permissions: ["alarms"] });          // test the extension without it
await ext.permissions.getAll();                                     // { permissions, origins }
```

`permissions.request` only works from a user action, so the helper runs it as one (a user gesture over DevTools in Chrome, a real click on a page button in Firefox). Firefox is started with its optional-permission prompt switched off, so it grants any optional permission. **Chrome asks the user about a permission that has a warning**, such as `tabs` or a website, and a test cannot answer: `grant` then stops after `timeoutMs` (default 4,000 ms) with an error that says so, or answers `false`, or is granted, depending on the Chrome. Permissions without a warning (`alarms`, `notifications`) work. For a website or a warning permission, list it in `host_permissions` or `permissions` in the manifest for the test build, and use `revoke` (which works for every optional permission) to test the extension without it. A required permission cannot be revoked.

### Setting up and reading storage

`ext.storage` writes and reads the extension's storage from the test, and works the same in Chrome and Firefox:

```ts
await ext.storage.set({ theme: "dark", user: { id: 7 } });   // area "local" by default; "sync" and "session" too
expect(await ext.storage.get("theme")).toEqual({ theme: "dark" });
await ext.storage.remove("theme");
await ext.storage.clear();

const popup = await ext.openPage("popup");                     // the popup now starts with that data
```

Values must be JSON-serializable, and the manifest needs the `storage` permission. The calls run in a blank extension page that extkit adds to the build folder for the length of the test (`extkit-test-bridge.html`, removed when `ext.close()` runs), so they do not depend on the background: Chrome stops an idle service worker, and Firefox's WebDriver BiDi does not list the background among the places it can run code. `ext.serviceWorker.evaluate` works in both: in Chrome it also starts the worker again if Chrome had stopped it, and in Firefox it runs in the [background page](#running-code-in-the-background).

### Which tool covers what

| You want to | Use |
|---|---|
| Open the popup or options page, run code in it, wait for a content script, in Chrome or Firefox | `launchTestExtension({ browser })` or `extkit test` |
| Set up or read storage before or after a step, in Chrome or Firefox | `ext.storage` |
| Grant or revoke an optional permission, in Chrome or Firefox | `ext.permissions` |
| Answer the requests a page (or Chrome's service worker) makes, in Chrome or Firefox | `ext.route` |
| Run an existing Playwright suite against your build (Chrome) | `launchPlaywrightExtension`, see [Playwright](#playwright) |
| The same with Puppeteer (Chrome or Firefox) | `launchPuppeteerExtension`, see [Puppeteer](#puppeteer) |
| Run an existing Selenium suite against a Firefox build | `launchSeleniumFirefoxExtension`, see [Selenium](#selenium) |
| Run an existing WebdriverIO suite against a Firefox build | `launchWebdriverioFirefoxExtension`, see [WebdriverIO](#webdriverio) |
| Build, audit, load in a browser and run the tests, as one report | `extkit loop` |
| Check that the build loads and a content script runs on a page | `extkit smoke --url <page>` |
| Unit-test logic without a browser | The [fake browser](#fake-browser-tests) |

A suite whose paths point at another tool's output folder (for example `.output/chrome-mv3`) needs no change in the suite: set `outDir` in `extkit.config` to that path (`outDir: ".output/chrome-mv3"`), or link `dist/chrome-mv3` to it. A suite that expects another tool's output file names (for example `rolldown-runtime-*.js`) needs those expectations changed: extkit names its chunks differently, and it is the suite that assumes the names, not the extension.

### Running in CI

A runner needs a display for a headed browser. On GitHub Actions use `xvfb-run bunx extkitjs test` on Linux. On macOS and Windows runners no extra step is needed. Set `EXTKIT_CHROMIUM_BINARY` to a Chrome you installed in an earlier step, or run `bunx extkitjs install-browser chrome` first.

## Playwright

Playwright can run end-to-end tests against an extkit build. This was run with Playwright 1.66.1 (on Node 26 and on Bun 1.5) and Chrome for Testing 159 on macOS. [Puppeteer](#puppeteer) has its own helper; Selenium was not tried.

`launchPlaywrightExtension` (from `extkitjs/playwright`) builds the project for Chrome, finds a Chrome that can load it, starts that Chrome with the extension and gives you the context and the extension id:

```bash
extkit install-browser chrome        # Chrome for Testing, once
npx playwright test                  # Node or Bun, either works
```

```ts
// extension.spec.ts
import { chromium, expect, test } from "@playwright/test";
import { launchPlaywrightExtension } from "extkitjs/playwright";

test("the popup renders", async () => {
  const { context, extensionId, close } = await launchPlaywrightExtension(chromium);
  try {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup/index.html`);
    await expect(page.locator("#title")).not.toBeEmpty();
  } finally {
    await close(); // closes the browser and removes its throwaway profile
  }
});
```

Options: `rootDir` (default: the current folder), `binary` (a Chrome path), `outDir` (a folder that is already built: it is loaded as it is and nothing is built), `headless` (default `true`), `args`, `timeoutMs` (how long to wait for the service worker, default 10 s) and `extkitCommand` (the command that runs extkit; the default is this package's own launcher). The result also has `outDir` and `binary`. Playwright is passed in, so extkit does not depend on it.

Things to know:

- **Node or Bun.** `extkitjs/playwright` is its own small entry point and loads on both, so a plain `npx playwright test` works. The helper builds by running the extkit command, which still needs Bun installed; on Node the launcher finds it and says how to install it if it is missing (see [Installation](/guide/installation#using-npm-npx-or-a-node-based-ci-image)). `extkitjs/testing` re-exports the helper and also loads on Node, but `createExtensionTestContext` in it builds in the same process and needs Bun (on Node it stops with a message saying so).
- **It needs a Chrome that still accepts `--load-extension`.** Google Chrome 137 and later ignores the flag. The helper uses the usual extkit order (`EXTKIT_CHROMIUM_BINARY`, your config, a browser from `extkit install-browser chrome`, then the system Chrome) and stops with a message if the result is Google Chrome, instead of starting a browser that never loads the extension. `extkit doctor` gives the same warning when Playwright or Puppeteer is in your `package.json`. Playwright's own Chromium also works: pass `binary: chromium.executablePath()`.
- **Build once, test in shards.** `launchPlaywrightExtension(chromium, { outDir: ".output/chrome-mv3" })` (also `launchPuppeteerExtension`) loads a folder that `extkit build -b chrome` made earlier, so CI builds once and shares the folder between shards. It is relative to `rootDir`, must hold `manifest.json`, and can come from another tool.
- **Extension pages are normal pages.** Open `chrome-extension://<id>/popup/index.html` or the options page with `page.goto`. The toolbar popup itself cannot be clicked from Playwright.
- **Each call builds the project again** unless you pass `outDir` (below), then starts a new browser. Keep these tests to a few that show the extension works as a whole; use the fake browser for logic.
- **Firefox:** Playwright has no supported way to load an extension in Firefox. Use [Puppeteer](#puppeteer), [Selenium](#selenium) or [WebdriverIO](#webdriverio) with their Firefox helpers, or `launchTestExtension({ browser: "firefox" })`.

### Without the helper

Playwright loads an extension only through a persistent context with the two Chrome flags:

```ts
import { chromium } from "@playwright/test";
import path from "node:path";

const extensionPath = path.resolve("dist/chrome-mv3"); // after `extkit build -b chrome`
const context = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROME_BIN, // Chrome for Testing or Chromium
  headless: true,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
});
const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
const extensionId = new URL(worker.url()).host;
```

## Puppeteer

`launchPuppeteerExtension` (from `extkitjs/puppeteer`) does the same for Puppeteer: it builds the project for Chrome, finds a Chrome that can load it, starts that Chrome with the extension and gives you the browser and the extension id. Pass it `puppeteer` or `puppeteer-core`; extkit does not depend on either.

```bash
extkit install-browser chrome        # Chrome for Testing, once
npm i -D puppeteer-core
```

```ts
import puppeteer from "puppeteer-core";
import { launchPuppeteerExtension } from "extkitjs/puppeteer";

const { browser, extensionId, close } = await launchPuppeteerExtension(puppeteer);
const page = await browser.newPage();
await page.goto("https://example.com/");        // a page your content script matches
const popup = await browser.newPage();
await popup.goto(`chrome-extension://${extensionId}/popup/index.html`);
await close();
```

Options are the same as for Playwright: `rootDir`, `binary`, `headless` (default `true`), `args`, `timeoutMs` and `extkitCommand`. It was run with puppeteer-core 26.3.0 and Chrome for Testing 159 on macOS, on Node 26 and on Bun 1.5. Notes:

- **It needs a Chrome that still accepts `--load-extension`.** Google Chrome 137 and later ignores the flag, so the helper stops with a message instead of starting a browser that would never load the extension. Chrome for Testing and Chromium work.
- **It turns off Puppeteer's `--disable-extensions`.** Puppeteer adds it by default, and it stops every extension from loading; the helper passes `ignoreDefaultArgs: ["--disable-extensions"]`.
- **Extension pages are normal pages.** Open `chrome-extension://<id>/popup/index.html` or the options page with `page.goto`. The toolbar popup itself cannot be clicked.
- **Firefox:** see below.

## Previewing the pages without an extension

`extkit preview --fake-api` builds for production and serves the build over `http://127.0.0.1:<port>/`, with a stand-in `chrome` / `browser` added to every HTML page. A popup, an options page or a side panel then opens in any browser tab, so you can look at it, click through it and take screenshots without loading the extension:

```bash
extkit preview --fake-api --storage seed.json --messages replies.json     # then open http://127.0.0.1:<port>/popup/index.html
```

| Flag | What it does |
|---|---|
| `--storage <file>` | What the pages start with, by storage area: `{ "local": { "theme": "dark" }, "sync": {}, "session": {}, "managed": { "policy": 1 } }` |
| `--messages <file>` | Canned answers for `runtime.sendMessage` when no other open page answers, by the message's `type` (or `action`, `command`, `name`, `kind`, `cmd`; a plain string message is its own key): `{ "getUser": { "name": "Ada" }, "*": null }`. `"*"` answers any other |
| `--locale <code>` | The language shown at first (default: the manifest's `default_locale`). It must exist in `_locales` |

| `--background` | Runs the built background script (the manifest's `service_worker`, `scripts` or `page`) in a hidden page, so messages, ports and events reach it. See below |

In the address of any page: `?extkit-reset` goes back to the seed (and starts the background as a fresh install), and `?extkit-locale=de` shows another language.

`extkit preview` also takes a folder that already is a build (`extkit preview dist/chrome-mv3 --fake-api`). A folder with a `manifest.json` and no `entrypoints` is served as it is and nothing is built.

### What the stand-in does

- **Storage.** `local`, `sync`, `session` and `managed`. `get` (a key, a list, an object of defaults, `null`), `set`, `remove`, `clear`, `getKeys`, `getBytesInUse`, `setAccessLevel` and `onChanged` (for the area and for `chrome.storage`, with old and new values, and no event when nothing changed). Values are copied as JSON, so a changed object does not change what was stored, and `undefined` values are dropped. `sync` has Chrome's limits (102,400 bytes, 8,192 per item, 512 items) and fails like Chrome does; `managed` is read-only. Calls return a Promise and also take a callback; an error rejects the Promise, or sets `runtime.lastError` inside the callback. The data is kept in the tab's `localStorage` (`sessionStorage` for `session`), so the pages of one preview share it, and a write in one page reaches the others as an `onChanged` event.
- **Messages and ports.** `runtime.sendMessage` reaches the `onMessage` listeners of the **other** open pages (not the sender's own, as in the browser), so a popup and an options page can talk. A listener answers with `sendResponse` (or returns `true` to answer later). With no listener open, the canned answer from `--messages` is used, and otherwise the call answers `undefined` and warns once. A listener that never answers gives up after 1.5 seconds. `runtime.connect` opens a port to the `onConnect` listeners of the other pages: `postMessage` and `onMessage` both ways, `disconnect` reaches the other end, closing a page ends its ports, and with nobody listening the port disconnects with the browser's "Receiving end does not exist" in `runtime.lastError`.
- **`runtime`, `extension`, `management`, `identity`.** `id`, `getURL`, `getManifest` (names in the language shown), `getPlatformInfo`, `openOptionsPage`, `reload`, `requestUpdateCheck`, `management.getSelf`, `identity.getRedirectURL`.
- **`i18n`.** `getMessage` with `$1` and named placeholders and `$$`, names matched without regard to case, the language, its base language (`pt_BR` then `pt`) and the default language as fallbacks, and the predefined `@@ui_locale`, `@@extension_id`, `@@bidi_dir` and the other `@@bidi_*` names (right-to-left for Arabic, Hebrew, Persian and Urdu). `getUILanguage`, `getAcceptLanguages`.
- **`tabs` and `windows`.** One tab and one window for the page. `tabs.query` filters by `active`, `url` patterns and `title`; `get`, `getCurrent`, `create` and `windows.create` (open the address), `update` (navigates), `remove` (closes), `reload`.
- **`action` (and `browserAction`).** The badge text and colour, the title, the popup, and the enabled state are kept and can be read back.
- **`alarms`.** Real timers: `create` (`delayInMinutes`, `periodInMinutes`, `when`, with or without a name), `get`, `getAll`, `clear`, `clearAll` and `onAlarm`. They live as long as the page that made them.
- **`permissions`.** The manifest's permissions and hosts are granted; `request` grants what `optional_permissions` and `optional_host_permissions` list (and rejects the rest), `remove` removes only optional ones, `contains` understands `<all_urls>`, and `onAdded` / `onRemoved` fire. Nothing asks the user.
- **Menus, notifications, commands, idle, side panel.** `contextMenus` / `menus` (`create`, `update`, `remove`, `removeAll`), `notifications` (logged to the console), `commands.getAll` from the manifest, `idle.queryState`, and `sidePanel` calls that succeed.
- **`scripting`.** `executeScript` runs `func` (with `args`) in the page and answers like the browser (`[{ frameId, result }]`; a thrown error rejects); `files` are loaded in the page itself, one after the other, from the extension's address (there is no other tab to inject into; a file that cannot be loaded rejects). `insertCSS` / `removeCSS`, and `registerContentScripts`, `getRegisteredContentScripts`, `updateContentScripts` and `unregisterContentScripts` keep their registrations, with the browser's "Duplicate script ID" and "Nonexistent script ID" errors.
- **`declarativeNetRequest`.** `updateDynamicRules` and `updateSessionRules` check the rules like the browser (an integer id of at least 1, a unique id, an action with a type, a condition, the 30,000 and 5,000 limits) and apply a call all or nothing, removing before adding. `getDynamicRules`, `getSessionRules`, `getEnabledRulesets` and `updateEnabledRulesets` (from `declarative_net_request.rule_resources`), `isRegexSupported`, the `MAX_NUMBER_OF_*` constants and the `RuleActionType`, `ResourceType` and `HeaderOperation` values. Dynamic rules stay in the tab's `localStorage`. Rules are kept, not applied: nothing is blocked.
- **`omnibox`.** `setDefaultSuggestion`, the `onInput*` events (fire them with `__extkitPreview.emit("omnibox.onInputChanged", "text", suggest)`) and the enums.
- **`cookies`.** `get`, `getAll`, `set`, `remove`, `getAllCookieStores` and `onChanged` (with `overwrite` and `explicit` causes), matched by domain (a cookie set with a `domain` reaches subdomains, a host-only one does not), path and `secure`. Kept in `localStorage`; the page's own cookies are not touched.
- **`bookmarks`.** A tree with "Bookmarks bar" and "Other bookmarks": `create`, `get`, `getChildren`, `getTree`, `getSubTree`, `getRecent`, `search`, `update`, `move`, `remove` (not a root or a non-empty folder), `removeTree` and the four events.
- **`history`, `downloads`, `offscreen`.** `history.addUrl`, `search`, `getVisits`, `deleteUrl`, `deleteRange`, `deleteAll` and the visit events; `downloads.download` (recorded, nothing is saved), `search`, `erase` and the events; `offscreen.createDocument` / `closeDocument` with the browser's one-document rule (the page is recorded, not opened) and `runtime.getContexts`. `topSites`, `sessions`, `tabGroups` and `browsingData` answer with empty results.
- **Everything else** (`tts`, `printing`, `proxy`, …) is reported once in the console as "not simulated", does nothing and answers `undefined`, so a missing API shows up as a message and not as a crash. Event objects such as `chrome.webNavigation.onCompleted` accept listeners that never fire.

### Running the background script

```bash
extkit preview --fake-api --background
```

The built background script (a service worker, a list of scripts, or a background page) runs in a hidden page of the preview, so `chrome.runtime.sendMessage`, `runtime.connect`, `onInstalled`, alarms and storage listeners in it work against the pages you open. The first page you open keeps that hidden page; if you close it, the next open page takes over (and the background starts again, as a service worker does). `runtime.onInstalled` fires with `reason: "install"` the first time and `runtime.onStartup` after that, once the script has loaded. In the page that keeps the background, `__extkitPreview.background` is the background's own set of controls, and `__extkitPreview.emit("action.onClicked", tab)` (in either) fires an event of the API, for things only a browser would trigger.

What differs from a service worker: it runs as a page script, so `importScripts` throws (bundle the script into one file), it has a DOM, and nothing stops it when it is idle. `install` and `activate` events are sent to it once after it loads, and `skipWaiting` and `clients` are stubs. Errors in it are shown in the console of the page that keeps it. Without `--background` no background script runs.

### Looking at what happened

`window.__extkitPreview` in the page console (or in a test that drives the page) shows what the page did:

```js
__extkitPreview.calls                    // every API call, newest last (up to 500): { api, args, at }
__extkitPreview.storage.dump("local")    // what is stored
__extkitPreview.state.action             // badge text, colour, title, popup, enabled
__extkitPreview.state.alarms() / .menus() / .notifications() / .permissions()
__extkitPreview.state.scripting() / .declarativeNetRequest() / .cookies() / .bookmarks() / .history() / .downloads() / .offscreen()
__extkitPreview.locale                   // and __extkitPreview.setLocale("de")
```

### What it is not

No content script runs, there are no real permission checks and nothing asks the user, and a background script runs only with `--background`. It is for looking at and trying out the UI. A setting that a real background script would change (a badge, a menu) changes only inside the page that asked, and `chrome.alarms` timers stop when the page closes. To test the extension itself, use [real browser tests](#real-browser-tests) or the [fake browser](#fake-browser-tests). The server only listens on `127.0.0.1` and never serves a file outside the build folder.

### Puppeteer with Firefox

```ts
const { browser, extensionId, geckoId, openPage, close } = await launchPuppeteerExtension(puppeteer, { browser: "firefox" });
const popup = await openPage("popup/index.html");     // a Puppeteer Page on the add-on's own page
console.log(await popup.evaluate(() => browser.runtime.id));
```

Puppeteer (24 or later) drives Firefox over WebDriver BiDi, and the helper builds for Firefox, finds Firefox (`EXTKIT_GECKO_BINARY`, config, `extkit install-browser firefox`, system), installs the add-on with `browser.installExtension` and starts Firefox with three settings a test needs: system access (so the add-on's own pages may be opened), a fixed `moz-extension://` address (so the test knows it before the add-on runs; `extensionId` is that id and `extensionUrl("popup/index.html")` is the full address), and the optional-permission prompt off. Use `openPage` for the add-on's pages: Puppeteer's own `page.goto` waits for events that an add-on page never sends and times out, so the helper sends the navigation over the BiDi connection. It was run with puppeteer-core 26.3.0 and Firefox on macOS. Only `extensionId`, `geckoId` and the address differ between the two browsers; `openPage`, `extensionUrl`, `close` and `browserName` are the same.

## Selenium

`launchSeleniumFirefoxExtension` (from `extkitjs/selenium`) builds for Firefox, starts it through geckodriver, installs the add-on as a temporary add-on and tells the test the add-on's address:

```ts
import * as selenium from "selenium-webdriver";
import * as firefox from "selenium-webdriver/firefox";
import { launchSeleniumFirefoxExtension } from "extkitjs/selenium";

const { driver, openPage, close } = await launchSeleniumFirefoxExtension({ Builder: selenium.Builder, firefox });
await openPage("popup/index.html");                                           // driver.get on the add-on's own page
await driver.findElement(selenium.By.id("save")).click();
await close();                                                                  // driver.quit()
```

Options: `rootDir`, `binary` (Firefox), `headless` (default `true`), `outDir` (a folder that is already built, installed as it is without building), `firefoxPrefs` (extra Firefox preferences; the ones the helper needs win), `geckodriverPath` (default: the one Selenium finds or fetches itself) and `extkitCommand`. Firefox is started with system access, a fixed `moz-extension://` address and the optional-permission prompt off, as in the Puppeteer helper; `extensionId`, `geckoId`, `extensionUrl(path)` and `outDir` are on the result. It was run with selenium-webdriver 4.55 and geckodriver 0.37 on macOS. Only Firefox is covered: for Chrome, give Selenium's `chrome.Options` `addArguments("--load-extension=<dir>")` with the folder from `extkit build`.

## WebdriverIO

`launchWebdriverioFirefoxExtension` (from `extkitjs/webdriverio`) builds for Firefox, starts it through geckodriver with WebDriver BiDi on, and installs the add-on with `browser.webExtensionInstall`:

```ts
import { remote } from "webdriverio";
import { launchWebdriverioFirefoxExtension } from "extkitjs/webdriverio";

const { browser, openPage, close } = await launchWebdriverioFirefoxExtension({ remote });
await openPage("popup/index.html");
await (await browser.$("#save")).click();
await close();                                   // deleteSession()
```

Options: `rootDir`, `binary` (Firefox), `headless` (default `true`), `outDir` and `firefoxPrefs` (as for Selenium), `geckodriverPath`, `logLevel` (default `"error"`) and `extkitCommand`. Like the Selenium helper it starts Firefox with system access, a fixed `moz-extension://` address (`extensionId`, `extensionUrl(path)`) and the optional-permission prompt off. It was run with webdriverio 10.2 and geckodriver 0.37 on macOS. Only Firefox is covered; for Chrome give `goog:chromeOptions` `args: ["--load-extension=<dir>"]`.

## Safari

Safari 26 and later install an unpacked extension through WebDriver, with no Xcode project and no signing, and `launchSafariExtension` (from `extkitjs/safari`) does it: it builds for Safari, starts `safaridriver`, opens a Safari automation window and installs the folder.

```ts
import { launchSafariExtension } from "extkitjs/safari";

const safari = await launchSafariExtension();
await safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "document.documentElement.dataset.cs === 'ran'" });
expect(await safari.execute("return document.title")).toBe("My page");
await safari.close();                                    // ends the session, stops the driver, quits the Safari window
```

### One test file on all three: `launchTestExtension({ browser: "safari" })`

`launchTestExtension` takes `browser: "safari"` (or `EXTKIT_TEST_BROWSER=safari`) and gives the same handle as in Chrome and Firefox, so a test file that opens a web page and uses the page actions runs on all three:

```ts
const ext = await launchTestExtension({ browser: "safari", outDir: "dist/safari-mv3", safari: { attended: true } });
const page = await ext.openPage("http://127.0.0.1:4000/");
await ext.waitForContentScript(page, "#my-widget");     // Safari: waits for the person to allow the extension, see below
await page.click({ role: "button", name: "Save" });
await page.expect("#status").toHaveText("Saved");
await ext.close();
```

What works, tried in a real Safari 27.3 on 1 January 2027: `openPage` with a full address (the first page is the session's window, the next ones are tabs, and a call on a page switches to its tab), all the page actions, the real mouse and keyboard, `page.on("console" | "pageerror")` (only what happens after the first listener, as elsewhere), `waitForPage` for a tab that a link opens, `pages()`, `bringToFront`, `waitForFunction`, right click, screenshots and `close`. `outDir` installs the folder as it is (it is not copied, and no helper page is written into it).

What is refused, each with a message that says so: `openPage("popup")` (give a full address; Safari's address for the extension changes in every session), `ext.route`, `ext.storage`, `ext.permissions`, `ext.clipboard`, `ext.serviceWorker`, `addInitScript`, `installClock` and `page.clock`, `stopBackground`, `waitForDownload`, `saveTrace`, `page.cdp`, `setColorScheme`, `setReducedMotion`, `setForcedColors`, `setInputFiles`, `setViewportSize` and `evaluateWithUserGesture`. `headless: true` is an error: Safari always opens a window. `ext.safari` is the helper underneath (`webdriver(...)` sends any WebDriver command).

**The access.** Safari asks a person to allow the extension on a website, and a test cannot. `waitForContentScript` is where that shows: if the content script does not appear, and `safari.attended` is true (the default when there is a terminal), it prints what to do in Safari once and waits up to `safari.accessTimeoutMs` (180 s), loading the page again now and then. With nobody at the machine it stops at once with the instructions as the error, so a CI runner fails with a clear message. A test that only uses a page and not the extension's content script does not need the access.

### Test what you ship: `outDir`

`launchSafariExtension({ outDir: "dist/safari-mv3" })` installs that folder as it is and builds nothing, so the test runs the files that the users get. The folder must hold a `manifest.json`; without `outDir` the project is built for Safari first.

### The same page actions as in Chrome and Firefox

`safari.page` has the actions of a page from `launchTestExtension`: `click`, `fill`, `press`, `focus`, `select`, `check`, `text`, `value`, `find`, `count`, `waitFor`, `expect(...)`, `frame`, the real `mouse` and `keyboard` (WebDriver Actions), `goto` (a full address), `reload`, `goBack`, `goForward`, `waitForURL`, `evaluate` and `screenshot`. The actions are the same function that runs inside the page in the other browsers, so a target such as `{ role: "button", name: "Save" }` means the same thing.

```ts
await safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "document.documentElement.dataset.cs === 'ran'" });
await safari.page.click({ role: "button", name: "Save" });
await safari.page.expect("#status").toHaveText("Saved");
```

The way in is `launchSafariExtension` and `safari.page`, not `launchTestExtension` and `openPage`, so a test file that runs on all three browsers needs a small switch at the top that picks the page. What is not in Safari: `ext.route`, page events (console, errors), the fake clock, init scripts, downloads, storage and permissions helpers, `pierce`, full-page screenshots, and the extension's own pages by name (`"popup"`), because Safari gives the extension a new address in every session. This part was run in a real Safari 27.3 (macOS, 1 January 2027) on a local page, with the page actions, `fill` with `real: true`, a real click, hover, a double click, the wheel, typing, `Enter`, `Escape`, the arrow keys, `Backspace`, `Shift+` and `Command+` combinations, a click inside an `<iframe>`, `goBack`, `goForward`, `waitForURL`, `reload` and a screenshot, and all of it worked. Two Safari habits are handled for you: it acts on the Return code for `Enter` (extkit sends that one), and it keeps a modifier pressed when the release comes in a call of its own, so a combination such as `ControlOrMeta+A` is sent as one sequence. Not checked: `Shift+Tab` (the focus left the field, and the page did not say where to), `F2`, the page actions on a page with the extension's own content script, and a busy machine. A string for `evaluate` that is not one expression runs as statements and returns nothing.

**One step needs a person.** Safari asks for the extension's access to a website in its own window, and a test cannot answer (browsers are not scripted that way, and Safari keeps the answer for the extension's id, which is new in every session). So `waitForAccess` opens the page, and when the extension is not working on it yet, it **prints what to do in Safari and waits**:

```text
extkit: the extension is installed in Safari, but it is not working on this site yet. Safari wants the person at the Mac to allow it.
  In the window that this test opened, the toolbar button with the puzzle piece and a warning sign is Safari's automation menu
  (Continue, Stop, Turn Off Automation), not the list of extensions, so the permission cannot be given from it.
  What to try, in the menu bar at the top of the screen (not in that window):
    1. Develop > Allow Unsigned Extensions (Safari turns this off again each time it starts).
    2. Safari > Settings > Extensions: turn the extension on.
    3. Allow it on 127.0.0.1:4173 (or on every website) there.
  Whether Safari lets an automation session's extension be switched on this way has not been confirmed. ...
```

It looks at the page every second, loads it again now and then, and carries on as soon as `ready` (JavaScript you give it, true once your content script has run) is true. It gives up after `timeoutMs` (default 3 minutes) with an error that repeats the instructions; `instructions` replaces the text. When the process has no terminal (CI), it fails at once with the same text instead of waiting for nobody (`attended: false` forces that). Needs `safaridriver --enable` once, and Safari > Develop > Developer Settings > Allow Remote Automation; `technologyPreview: true` uses Safari Technology Preview's driver.

**Status: unproven.** We ran this on Safari 27.3 three times. The install works and the printed text appears, but nobody has yet got the extension working on a page: in the automation window the toolbar button with the puzzle piece and a warning sign opens only Safari's automation menu (Continue, Stop, Turn Off Automation), and the page loaded without the content script running. Whether the extension can be switched on from Safari > Settings > Extensions for an automation session is not confirmed, so `waitForAccess` may never succeed. Until someone confirms a way, use this helper to check that an extension installs, not to test what it does.

What it does and does not give you: `navigate`, `execute`, `title`, `url` and `screenshot` on the page; the driver's address and session id for a WebDriver client of your own. It does **not** open the extension's own pages (popup, options): Safari's address for them has an id that `safaridriver` does not return. A content script can read it (`browser.runtime.getURL("")`), and that is how a test can reach them once it has access. There is no network mocking in Safari. Only the install, the printed steps and the closing were run for real; the wording of the steps in Safari's own window has not been confirmed by someone clicking through it, so tell us where it differs.

### WebDriver BiDi in Safari is not usable yet

`safaridriver` in Safari 27.3 has a `--bidi` option, and the helper does not use it: it drives Safari with classic WebDriver, which is what installs the extension, runs scripts and takes screenshots. The BiDi side was tried on 1 January 2027 (macOS, Safari 27.3). A session made over HTTP cannot be reached from the BiDi address (`invalid session id`). A session made by BiDi itself (`session.new`) answers `session.new`, `session.subscribe`, `session.end` and, in some runs, `browsingContext.getTree`, and then sends no reply at all to `script.evaluate`, `browsingContext.navigate`, a screenshot, input, `network.addIntercept`, `webExtension.install` or even a command that does not exist. Safari reports `safari:experimentalWebSocketUrl: false`, so it is an unfinished feature in that release. Until that changes, Safari has no request mocking (`ext.route`), no shared real-input backend and no page events as Chrome and Firefox have, and extkit does not try to use BiDi there. This page is checked again with each new Safari release.


## Testing a Svelte UI

To import `.svelte` files in a test, preload the plugin: `bun test --conditions=browser --preload extkitjs/svelte-test`. See [API Reference](/api/).

## What this does not cover

- **Granting permissions that need the user's approval in Chrome** (a website, `tabs`): see [Granting and revoking permissions](#granting-and-revoking-permissions). **Network mocking** of the Firefox extension's background and of Safari: see [Mocking the network](#mocking-the-network).
- **Safari in `launchTestExtension`.** It has no Safari target. Use [launchSafariExtension](#safari), which needs a person for one step.

- **Selenium with Chrome.** The Selenium helper covers Firefox only; for Chrome pass `--load-extension` to `chrome.Options`. [Playwright](#playwright) and [Puppeteer](#puppeteer) have helpers for Chrome.
- **Safari.** There is no live-browser test for Safari. Build tests and fake browser tests work. See [Safari](/guide/essentials/safari).
- **Store review.** `extkit audit` checks the things reviewers reject for, and does not replace a real review. See [Publishing](/guide/essentials/publishing).

## See also

- [Dev Server & Live Reload](/guide/essentials/dev-and-testing)
- [Build Checks](/guide/essentials/build-checks)
- [Storage](/storage) and [Typed RPC](/rpc-and-dnr)
