// A Firefox that has only just installed the extension is not ready for a test yet: the debugging session of the client that installed it is
// still ending (Firefox allows one at a time), and the extension's background page may not have started. `launchTestExtension` waits for
// both before it hands the browser to the test, so the first call of a test works.
import { retryAttempts } from "./retry";

interface BidiLike {
  send<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts the test's own BiDi session. Firefox refuses a second session while the first is still ending, and says so with an error, so the
 * command is sent again for up to about ten seconds. The error of the last attempt is thrown when none worked.
 */
export async function startBidiSession(client: BidiLike, sleep: Sleep = realSleep): Promise<void> {
  await retryAttempts(
    async () => {
      await client.send("session.new", { capabilities: {} }, 3000);
      // The session must answer before it counts as started.
      await client.send("browsingContext.getTree", {}, 3000);
    },
    { delaysMs: [100, 150, 250, 400, 600, 800, 1000, 1000, 1000, 1000, 1000, 1000], sleep },
  );
}

/** The ID in the extension's moz-extension:// address, asked again until Firefox has one (it is missing right after install on a slow start). */
export async function waitForExtensionUuid(
  client: BidiLike,
  extensionId: string,
  sleep: Sleep = realSleep,
  attempts = 25,
): Promise<string | undefined> {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await client.send<{ extensions?: Array<{ id?: string; policy?: { uuid?: string } | null }> }>("webExtension.moz:listExtensions", {}, 3000);
      const uuid = res.extensions?.find((e) => e.id === extensionId)?.policy?.uuid;
      if (uuid) return uuid;
    } catch { /* not ready yet */ }
    await sleep(200);
  }
  return undefined;
}

/** True when the manifest declares a background page that Firefox runs (`background.scripts` or `background.page`). */
export function declaresBackgroundPage(manifest: unknown): boolean {
  const background = (manifest as { background?: { scripts?: unknown; page?: unknown } } | undefined)?.background;
  if (!background || typeof background !== "object") return false;
  return Array.isArray(background.scripts) ? background.scripts.length > 0 : typeof background.page === "string";
}

/** Expression that is true once the background page exists. */
export const BACKGROUND_READY_EXPRESSION =
  "(async () => { const api = globalThis.browser ?? globalThis.chrome; return Boolean(await api.runtime.getBackgroundPage()); })()";

/** Asks `isUp` until it says the background is there, for at most `timeoutMs`. Best effort: it returns false instead of throwing. */
export async function waitForBackground(
  isUp: () => Promise<boolean>,
  timeoutMs = 8000,
  sleep: Sleep = realSleep,
  now: () => number = Date.now,
): Promise<boolean> {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (await isUp().catch(() => false)) return true;
    await sleep(100);
  }
  return false;
}
