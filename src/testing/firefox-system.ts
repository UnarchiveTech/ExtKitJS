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
