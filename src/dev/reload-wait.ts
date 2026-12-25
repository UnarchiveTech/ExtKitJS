/**
 * Waits until the extension's worker has reported that it injected a content script into the open tabs (or `maxMs` has
 * passed), then a short moment for the remaining tabs. extkit reloads the extension over DevTools after an injection, and
 * the reload stops the worker, so it has to come after the injections and not after a fixed wait that costs every save.
 */
export async function waitForInjections(
  injectionCount: () => number,
  countBefore: number,
  options: { maxMs?: number; settleMs?: number; pollMs?: number } = {},
): Promise<{ waitedMs: number; reported: boolean }> {
  const { maxMs = 1500, settleMs = 100, pollMs = 10 } = options;
  const started = Date.now();
  let reported = false;
  while (Date.now() - started < maxMs) {
    if (injectionCount() > countBefore) {
      reported = true;
      break;
    }
    await Bun.sleep(pollMs);
  }
  if (reported) await Bun.sleep(settleMs);
  return { waitedMs: Date.now() - started, reported };
}
