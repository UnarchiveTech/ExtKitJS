// Moving a test page to another address or document, and waiting until the new document is there. Done from inside the page (`location`), so it is the
// same in Chrome and Firefox: the old document is marked, and the move is over when a document without the mark answers.

import { sleep } from "./sleep";

type Evaluate = <T>(fn: string | ((...args: never[]) => T), ...args: unknown[]) => Promise<T>;

export interface NavigationOptions {
  /** How long to wait for the new document, in milliseconds. Default: 15000. */
  timeoutMs?: number;
}

export interface TestPageNavigation {
  /** The address the page shows now (`page.url` is the one it was opened at). */
  currentUrl(): Promise<string>;
  /** Reloads the page and resolves once the new document has loaded. */
  reload(options?: NavigationOptions): Promise<void>;
  /** Goes to an address, or to a page of the extension (`"popup"`, `"options.html"`), and resolves once it has loaded. */
  goto(urlOrPage: string, options?: NavigationOptions): Promise<void>;
  /** Goes one step back in the page's history; resolves once the address has changed and the page has loaded. */
  goBack(options?: NavigationOptions): Promise<void>;
  /** Goes one step forward in the page's history. */
  goForward(options?: NavigationOptions): Promise<void>;
  /** Waits until the page's address is this one (a string is the whole address; a RegExp or a function is tested against it). Resolves with the address. */
  waitForURL(url: string | RegExp | ((url: string) => boolean), options?: NavigationOptions): Promise<string>;
}

const MARK = "__extkitDocument";

export function createNavigation(evaluate: Evaluate, resolve: (urlOrPage: string) => string): TestPageNavigation {
  const read = (): Promise<string> => evaluate<string>("location.href");
  /** True once the page answers from a document that does not have the mark and has finished loading. A page between documents does not answer, which is "not yet". */
  const fresh = (): Promise<boolean> => evaluate<boolean>(`!window.${MARK} && document.readyState === "complete"`).catch(() => false);
  const mark = () => evaluate(`window.${MARK} = true`);
  const until = async (done: () => Promise<boolean>, what: string, timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    while (!(await done())) {
      if (Date.now() >= deadline) throw new Error(`[extkit test] ${what} did not finish within ${timeoutMs} ms.`);
      await sleep(50);
    }
  };
  const move = async (code: string, what: string, timeoutMs: number) => {
    await mark();
    // The page is gone before the call answers, which is not an error here.
    await evaluate(code).catch(() => undefined);
    await until(fresh, what, timeoutMs);
  };
  return {
    currentUrl: read,
    reload: (options) => move("location.reload()", "The reload", options?.timeoutMs ?? 15_000),
    goto: async (urlOrPage, options) => {
      const target = resolve(urlOrPage);
      const timeoutMs = options?.timeoutMs ?? 15_000;
      const here = await read();
      const onlyHash = target.split("#")[0] === here.split("#")[0] && target.includes("#");
      if (onlyHash) {
        await evaluate(`location.href = ${JSON.stringify(target)}`);
        await until(async () => (await read()) === target, "Going to the address", timeoutMs);
        return;
      }
      await move(`location.href = ${JSON.stringify(target)}`, "Going to the address", timeoutMs);
    },
    goBack: async (options) => {
      const before = await read();
      await evaluate("history.back()").catch(() => undefined);
      await until(async () => (await evaluate<string>("location.href").catch(() => before)) !== before && (await evaluate<boolean>('document.readyState === "complete"').catch(() => false)), "Going back", options?.timeoutMs ?? 15_000);
    },
    goForward: async (options) => {
      const before = await read();
      await evaluate("history.forward()").catch(() => undefined);
      await until(async () => (await evaluate<string>("location.href").catch(() => before)) !== before && (await evaluate<boolean>('document.readyState === "complete"').catch(() => false)), "Going forward", options?.timeoutMs ?? 15_000);
    },
    waitForURL: async (url, options) => {
      const timeoutMs = options?.timeoutMs ?? 15_000;
      const matches = (now: string) => (typeof url === "string" ? now === url : typeof url === "function" ? url(now) : url.test(now));
      const deadline = Date.now() + timeoutMs;
      let last = "";
      for (;;) {
        last = await read().catch(() => last);
        if (last && matches(last)) return last;
        if (Date.now() >= deadline) throw new Error(`[extkit test] The page's address is ${last || "unknown"}, and it never matched ${String(url)} within ${timeoutMs} ms.`);
        await sleep(50);
      }
    },
  };
}
