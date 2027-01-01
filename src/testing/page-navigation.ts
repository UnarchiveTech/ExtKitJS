// Moving a test page to another address or document, and waiting until the new document is there. Done from inside the page (`location`), so it is the
// same in Chrome and Firefox: the old document is marked, and the move is over when a document without the mark answers.

import { sleep } from "./sleep";

type Evaluate = <T>(fn: string | ((...args: never[]) => T), ...args: unknown[]) => Promise<T>;

export interface NavigationOptions {
  /** How long to wait for the new document, in milliseconds. Default: 15000. */
  timeoutMs?: number;
}

export interface WaitForFunctionOptions {
  /** How long to wait, in milliseconds. Default: 4000. */
  timeoutMs?: number;
  /** How often the function is run, in milliseconds. Default: 50. */
  pollMs?: number;
  /** Arguments for the function (JSON-able). */
  args?: unknown[];
}

export interface TestPageNavigation {
  /**
   * Runs the function (or expression) in the page again and again until it gives something truthy, and resolves with that value. A run that throws counts as "not yet"
   * (the page may be between documents, or the thing it looks at is not there yet); the last error is in the message if the time runs out.
   *
   * ```ts
   * await page.waitForFunction(() => document.querySelectorAll("li").length >= 3);
   * const id = await page.waitForFunction((prefix: string) => document.body.dataset.id?.startsWith(prefix), { args: ["job-"] });
   * ```
   */
  waitForFunction<T>(fnOrExpr: string | ((...args: never[]) => T), options?: WaitForFunctionOptions): Promise<NonNullable<Awaited<T>>>;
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
    waitForFunction: async <T>(fnOrExpr: string | ((...args: never[]) => T), options?: WaitForFunctionOptions) => {
      const timeoutMs = options?.timeoutMs ?? 4000;
      const deadline = Date.now() + timeoutMs;
      let lastError = "";
      for (;;) {
        try {
          const value = await evaluate<T>(fnOrExpr, ...(options?.args ?? []));
          if (value) return value as NonNullable<Awaited<T>>;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
        if (Date.now() >= deadline) throw new Error(`[extkit test] waitForFunction: the function did not give a truthy value within ${timeoutMs} ms.${lastError ? ` The last error was: ${lastError}` : ""}`);
        await sleep(options?.pollMs ?? 50);
      }
    },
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
