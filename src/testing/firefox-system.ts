// Stopping an extension's background in Firefox. WebDriver BiDi cannot reach the background, and `extension.terminateBackground()` exists only in the browser's own,
// privileged context. extkit starts every Firefox with system access for the debugging connection (see THREAT_MODEL.md), and that lets BiDi run code there (`"moz:scope": "chrome"`), so the stop is one script in it.

/** The expression that stops the background of an extension and answers with its state once Firefox says it has stopped. */
export function stopBackgroundExpression(extensionId: string, timeoutMs: number): string {
  return `(async () => {
  const policy = WebExtensionPolicy.getByID(${JSON.stringify(extensionId)});
  if (!policy) throw new Error("Firefox has no extension with the id " + ${JSON.stringify(extensionId)});
  const extension = policy.extension;
  const deadline = Date.now() + ${timeoutMs};
  while (extension.backgroundState !== "stopped") {
    if (Date.now() > deadline) throw new Error("the background is still " + extension.backgroundState);
    // Firefox says no while it considers the background busy; asking again is what works.
    try { await extension.terminateBackground(); } catch (e) { /* try again */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return extension.backgroundState;
})()`;
}

interface Bidi {
  send<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

/** Stops the extension's background through the BiDi connection of the test. */
export async function stopFirefoxBackground(bidi: Bidi, extensionId: string, timeoutMs = 10_000): Promise<void> {
  const tree = await bidi.send<{ contexts?: Array<{ context?: string }> }>("browsingContext.getTree", { "moz:scope": "chrome" });
  const context = tree.contexts?.[0]?.context;
  if (!context) throw new Error("[extkit test] Firefox shows no window of its own to run the stop in.");
  const res = await bidi.send<{ exceptionDetails?: { text?: string } }>(
    "script.evaluate",
    { expression: stopBackgroundExpression(extensionId, timeoutMs), target: { context }, awaitPromise: true },
    timeoutMs + 5000,
  );
  if (res.exceptionDetails) throw new Error(`[extkit test] Could not stop the background: ${res.exceptionDetails.text ?? "unknown error"}`);
}

/** The expression that selects the tab whose page has `window.name` equal to `marker`, in the browser's own context (where `gBrowser` is). True when it found one. */
export function selectTabExpression(marker: string): string {
  return `(() => {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of win.gBrowser.tabs) {
      const context = tab.linkedBrowser.browsingContext;
      if (context && context.name === ${JSON.stringify(marker)}) {
        win.gBrowser.selectedTab = tab;
        return true;
      }
    }
  }
  return false;
})()`;
}

/**
 * Brings the tab of a page to the front when the protocol's own command cannot (an extension page is in a privileged scope). The page is found by its `window.name`, set
 * for the occasion by `mark` and put back by `unmark`, so two pages with the same address are told apart.
 */
export async function selectFirefoxTab(bidi: Bidi, mark: (name: string) => Promise<void>, unmark: () => Promise<void>): Promise<boolean> {
  const marker = `extkit-front-${Math.random().toString(36).slice(2)}`;
  await mark(marker);
  try {
    const tree = await bidi.send<{ contexts?: Array<{ context?: string }> }>("browsingContext.getTree", { "moz:scope": "chrome" });
    const context = tree.contexts?.[0]?.context;
    if (!context) return false;
    const res = await bidi.send<{ result?: { value?: boolean }; exceptionDetails?: { text?: string } }>("script.evaluate", {
      expression: selectTabExpression(marker),
      target: { context },
      awaitPromise: false,
    });
    return res.result?.value === true;
  } finally {
    await unmark();
  }
}

/**
 * The expression that fixes the size of the browser element of the tab whose page has `window.name` equal to `marker` (or frees it, with `size` null). Firefox will not make a
 * window narrower than about 500 pixels, but the element that shows the page can be any size inside it, which is what the page then reports as its viewport.
 */
export function constrainTabExpression(marker: string, size: { width: number; height: number } | null): string {
  return `(() => {
  const size = ${JSON.stringify(size)};
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of win.gBrowser.tabs) {
      const context = tab.linkedBrowser.browsingContext;
      if (!context || context.name !== ${JSON.stringify(marker)}) continue;
      const style = tab.linkedBrowser.style;
      for (const name of ["width", "height", "min-width", "min-height", "max-width", "max-height", "flex"]) style.removeProperty(name);
      if (size) {
        style.setProperty("flex", "none", "important");
        for (const name of ["width", "min-width", "max-width"]) style.setProperty(name, size.width + "px", "important");
        for (const name of ["height", "min-height", "max-height"]) style.setProperty(name, size.height + "px", "important");
      }
      return true;
    }
  }
  return false;
})()`;
}

/** Sets (or, with null, removes) the fixed size of the page's browser element, from the browser's own context. True when the page's tab was found. */
export async function constrainFirefoxTab(bidi: Bidi, mark: (name: string) => Promise<void>, unmark: () => Promise<void>, size: { width: number; height: number } | null): Promise<boolean> {
  const marker = `extkit-size-${Math.random().toString(36).slice(2)}`;
  await mark(marker);
  try {
    const tree = await bidi.send<{ contexts?: Array<{ context?: string }> }>("browsingContext.getTree", { "moz:scope": "chrome" });
    const context = tree.contexts?.[0]?.context;
    if (!context) return false;
    const res = await bidi.send<{ result?: { value?: boolean }; exceptionDetails?: { text?: string } }>("script.evaluate", { expression: constrainTabExpression(marker, size), target: { context }, awaitPromise: false });
    if (res.exceptionDetails) throw new Error(`[extkit test] Could not set the size of the page: ${res.exceptionDetails.text ?? "unknown error"}`);
    return res.result?.value === true;
  } finally {
    await unmark();
  }
}

/** The expression that closes the sidebar in every browser window, in the browser's own context. True when a window had one open. */
export const CLOSE_SIDEBAR_EXPRESSION = `(() => {
  let closed = false;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const sidebar = win.SidebarController ?? win.SidebarUI;
    if (sidebar && sidebar.isOpen) {
      sidebar.hide();
      closed = true;
    }
  }
  return closed;
})()`;

/**
 * Firefox opens the sidebar of an extension that has one (`sidebar_action`) as it installs, which puts an extra extension page in every test run. The sidebar is closed
 * from the browser's own context, as soon as the test can talk to the browser.
 */
export async function closeFirefoxSidebar(bidi: Bidi): Promise<boolean> {
  const tree = await bidi.send<{ contexts?: Array<{ context?: string }> }>("browsingContext.getTree", { "moz:scope": "chrome" });
  const context = tree.contexts?.[0]?.context;
  if (!context) return false;
  const res = await bidi.send<{ result?: { value?: boolean } }>("script.evaluate", { expression: CLOSE_SIDEBAR_EXPRESSION, target: { context }, awaitPromise: false });
  return res.result?.value === true;
}
