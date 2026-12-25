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

`fakeBrowser` is an in-memory stand-in for `chrome` and `browser`. It has `runtime` (`getURL`, `getManifest`, `onMessage`, `onInstalled`, `sendMessage`), `i18n`, and `storage.local` and `storage.sync`. It is not the whole API: anything else is undefined, so a call to it throws. Put it on the global before you load your code:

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
| `fakeBrowser.reset()` | Start every test from a clean browser |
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

- The functions you pass to `evaluate` run in the browser, not in your test. They cannot use variables from the test, so pass values as extra arguments: `page.evaluate((x) => x * 2, 21)`.
- `ext.extensionId`, `ext.outDir` and `ext.debugPort` are on the handle. `debugPort` is a Chrome DevTools Protocol port, if you need to drive the browser yourself.
- Tests that open a browser are slow. Keep them to a few that show the extension works as a whole, and cover the logic with the fake browser.
- For Firefox, use `extkit test --browser firefox` or set `EXTKIT_TEST_BROWSER=firefox`.

### Running in CI

A runner needs a display for a headed browser. On GitHub Actions use `xvfb-run bunx extkitjs test` on Linux. On macOS and Windows runners no extra step is needed. Set `EXTKIT_CHROMIUM_BINARY` to a Chrome you installed in an earlier step, or run `bunx extkitjs install-browser chrome` first.

## Playwright

Playwright can run end-to-end tests against an extkit build. This was run with Playwright 1.66.1 (on Node 26 and on Bun 1.5) and Chrome for Testing 159 on macOS; Puppeteer and Selenium were not tried.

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

Options: `rootDir` (default: the current folder), `binary` (a Chrome path), `headless` (default `true`), `args`, `timeoutMs` (how long to wait for the service worker, default 10 s) and `extkitCommand` (the command that runs extkit; the default is this package's own launcher). The result also has `outDir` and `binary`. Playwright is passed in, so extkit does not depend on it.

Things to know:

- **Node or Bun.** `extkitjs/playwright` is its own small entry point and loads on both, so a plain `npx playwright test` works. The helper builds by running the extkit command, which still needs Bun installed; on Node the launcher finds it and says how to install it if it is missing (see [Installation](/guide/installation#using-npm-npx-or-a-node-based-ci-image)). `extkitjs/testing` loads on Bun only; it re-exports the helper for Bun users.
- **It needs a Chrome that still accepts `--load-extension`.** Google Chrome 137 and later ignores the flag. The helper uses the usual extkit order (`EXTKIT_CHROMIUM_BINARY`, your config, a browser from `extkit install-browser chrome`, then the system Chrome) and stops with a message if the result is Google Chrome, instead of starting a browser that never loads the extension. `extkit doctor` gives the same warning when Playwright or Puppeteer is in your `package.json`. Playwright's own Chromium also works: pass `binary: chromium.executablePath()`.
- **Extension pages are normal pages.** Open `chrome-extension://<id>/popup/index.html` or the options page with `page.goto`. The toolbar popup itself cannot be clicked from Playwright.
- **Each call builds the project again**, then starts a new browser. Keep these tests to a few that show the extension works as a whole; use the fake browser for logic.
- **Firefox:** Playwright has no supported way to load an extension in Firefox. Use `extkit test --browser firefox`, or Selenium's add-on install.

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

## Testing a Svelte UI

To import `.svelte` files in a test, preload the plugin: `bun test --conditions=browser --preload extkitjs/svelte-test`. See [API Reference](/api/).

## What this does not cover

- **Puppeteer and Selenium.** extkit has no integration with them and they were not tried. Build with `extkit build` and load `dist/<browser>-mv<n>` the way that tool documents. [Playwright](#playwright) was tried and works for Chrome.
- **Safari.** There is no live-browser test for Safari. Build tests and fake browser tests work. See [Safari](/guide/essentials/safari).
- **Store review.** `extkit audit` checks the things reviewers reject for, and does not replace a real review. See [Publishing](/guide/essentials/publishing).

## See also

- [Dev Server & Live Reload](/guide/essentials/dev-and-testing)
- [Build Checks](/guide/essentials/build-checks)
- [Storage](/storage) and [Typed RPC](/rpc-and-dnr)
