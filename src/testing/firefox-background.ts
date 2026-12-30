// `ext.serviceWorker.evaluate` in Firefox. WebDriver BiDi does not list an extension's background page among the realms it can run code in,
// so the code runs in an extension page of the test instead (`extkit-test-bridge.html`), which asks Firefox for the background window
// (`runtime.getBackgroundPage()`) and runs the code with that window's variables in scope. The extension page's own content security policy
// forbids `eval` and `Function`, so the code is not compiled again there: the whole call is one expression that BiDi compiles.

export const NO_BACKGROUND =
  "This Firefox extension has no background page to run code in. Firefox runs `background.scripts` (and `background.page`) as a page; a manifest with only `background.service_worker` has none.";

/**
 * Wraps a call expression (`(fn)(args)`) so that it runs with the background window's variables in scope: `counter`, `chrome`, `browser`
 * and a function the background defined mean the background's own, and an assignment to an existing one changes it.
 */
export function inBackground(callExpression: string): string {
  return `(async () => {
  const __extkitApi = globalThis.browser ?? globalThis.chrome;
  const __extkitBackground = await __extkitApi.runtime.getBackgroundPage();
  if (!__extkitBackground) throw new Error(${JSON.stringify(NO_BACKGROUND)});
  with (__extkitBackground) {
    return await (${callExpression});
  }
})()`;
}
