// For code that needs Bun only when it runs, not when it is imported: a Node user gets a sentence instead of "ReferenceError: Bun is not defined".

/** Throws a clear error unless this process is Bun. `what` names the thing that needs it. */
export function assertBun(what: string, runtime: { Bun?: unknown } = globalThis): void {
  if (typeof runtime.Bun !== "undefined") return;
  throw new Error(
    `${what} needs Bun, because it runs the build in this process. Run the tests with Bun, or build with the extkit command and load the folder: ` +
      'launchPlaywrightExtension and launchPuppeteerExtension (import them from "extkitjs/playwright" or "extkitjs/puppeteer") work on Node.',
  );
}
