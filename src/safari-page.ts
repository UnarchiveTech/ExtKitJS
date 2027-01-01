// The page of a Safari test, with the same actions as a page of `launchTestExtension` in Chrome and Firefox: `click`, `fill`, `press`, `text`, `expect(...)`,
// `mouse`, `keyboard`, `goto`, `reload`, `screenshot`. The actions run inside the page (the same function as in the other browsers), and the real mouse
// and keyboard are WebDriver's Actions, which safaridriver answers. It needs nothing but a way to send WebDriver requests, so a test can give it a
// stand-in, and it uses no Bun API (it is part of `extkitjs/safari`, which also runs on Node).
//
// What Safari cannot do here: request routes, page events (console, errors), raw protocol access, a fake clock, init scripts and downloads need a browser
// protocol that Safari 27.3 does not offer (its WebDriver BiDi does not answer). Those are not on this page, rather than present and failing.
import { writeFile } from "node:fs/promises";
import { createNavigation, type TestPageNavigation } from "./testing/page-navigation";
import { createPageActions, type TestPageActions } from "./testing/page-actions";
import { bidiInputBackend, createRealInput, keyInfo, parseCombo, type TestKeyboard } from "./testing/real-input";

/** Sends a WebDriver command for the session: `request("POST", "/actions", body)`. The answer is the command's `value`. */
export type SafariRequest = (method: string, path: string, body?: unknown, timeoutMs?: number) => Promise<unknown>;

export interface SafariPage extends TestPageActions, TestPageNavigation {
  /**
   * Runs JavaScript in the page and gives what it returns (a promise is waited for). A function is called with `args` (JSON-able); a string is an
   * expression (`await page.evaluate("document.title")`) or, when it is not one, a list of statements that run and give nothing back; write a function to get a value from several statements.
   */
  evaluate: <T = unknown>(fnOrExpr: string | ((...args: never[]) => T), ...args: unknown[]) => Promise<T>;
  /** A PNG of what is on screen. With `path`, the image is also written to that file. `fullPage` is not available in Safari. */
  screenshot: (options?: { path?: string | undefined; fullPage?: boolean | undefined }) => Promise<Uint8Array>;
}

/** The marker of an error that the page's own code threw, to tell it from a value that happens to be an object. */
const FAILED = "__extkitFailed";

const SCRIPT = `const done = arguments[arguments.length - 1];
const fail = (e) => done({ ${FAILED}: String((e && e.message) || e) });
try { Promise.resolve(CALL).then((v) => done({ value: v === undefined ? null : v }), fail); } catch (e) { fail(e); }`;
/** The same for a list of statements: they run, and nothing comes back (a statement has no value to give). */
const STATEMENTS = `const done = arguments[arguments.length - 1];
const fail = (e) => done({ ${FAILED}: String((e && e.message) || e) });
try { STATEMENTS\ndone({ value: null }); } catch (e) { fail(e); }`;
/** What a browser says when the text is not one expression. Nothing has run then, so trying it as statements cannot run anything twice. */
const NOT_AN_EXPRESSION = /syntax|unexpected (token|identifier|keyword|end|number|string)/i;

/** Safari's WebDriver takes Return (E006) for the Enter key and does not act on Enter (E007), which Chrome and Firefox take. */
const safariKeys = (actions: unknown[]): unknown[] =>
  actions.map((a) => {
    const set = a as { type?: string; actions?: Array<{ value?: string }> };
    return set.type === "key" ? { ...set, actions: set.actions?.map((k) => (k.value === "\uE007" ? { ...k, value: "\uE006" } : k)) } : a;
  });

export function createSafariPage(request: SafariRequest): SafariPage {
  const evaluate = async <T>(fnOrExpr: string | ((...args: never[]) => T), ...args: unknown[]): Promise<T> => {
    const call = typeof fnOrExpr === "function" ? `(${fnOrExpr.toString()})(...arguments[0])` : `(${fnOrExpr})`;
    const run = (script: string) => request("POST", "/execute/async", { script, args: [args] }, 60_000) as Promise<{ value?: T; [FAILED]?: string } | null>;
    let answer: { value?: T; [FAILED]?: string } | null;
    try {
      answer = await run(SCRIPT.replace("CALL", () => call));
    } catch (error) {
      if (typeof fnOrExpr === "function" || !NOT_AN_EXPRESSION.test(error instanceof Error ? error.message : String(error))) throw error;
      answer = await run(STATEMENTS.replace("STATEMENTS", () => fnOrExpr));
    }
    if (answer && typeof answer === "object" && FAILED in answer) throw new Error(String(answer[FAILED]));
    return (answer?.value ?? null) as T;
  };
  const input = createRealInput(bidiInputBackend((actions) => request("POST", "/actions", { actions: safariKeys(actions) })));
  // Safari keeps a modifier pressed when its release comes in a call of its own (the next key then arrives as a shortcut: Command+Z instead of Z, and
  // `DELETE /actions` does not clear it). A combination is therefore sent as one sequence in one call, which Safari releases properly.
  const keyboard: TestKeyboard = {
    ...input.keyboard,
    press: async (combo) => {
      const { modifiers, key } = parseCombo(combo);
      const code = (name: string) => keyInfo(name).bidi;
      const down = (name: string) => ({ type: "keyDown", value: code(name) });
      const up = (name: string) => ({ type: "keyUp", value: code(name) });
      const sequence = [...modifiers.map(down), down(key), up(key), ...[...modifiers].reverse().map(up)];
      await request("POST", "/actions", { actions: safariKeys([{ type: "key", id: "extkit-keys", actions: sequence }]) });
    },
  };
  const realInput = { mouse: input.mouse, keyboard };
  const actions = createPageActions(evaluate as never, realInput);
  const navigation = createNavigation(evaluate as never, (urlOrPage) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(urlOrPage)) return urlOrPage;
    throw new Error(`[extkit test] Safari gives the extension a new address in every session, so "${urlOrPage}" is not an address here: give a full one (https://..., http://127.0.0.1:...).`);
  });
  return {
    ...actions,
    ...navigation,
    evaluate,
    screenshot: async (options) => {
      if (options?.fullPage) throw new Error("[extkit test] Safari cannot take a full-page screenshot through WebDriver: use screenshot() for what is on screen.");
      const png = new Uint8Array(Buffer.from(String(await request("GET", "/screenshot")), "base64"));
      if (options?.path) await writeFile(options.path, png);
      return png;
    },
  };
}
