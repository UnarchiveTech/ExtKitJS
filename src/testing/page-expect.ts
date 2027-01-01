// `page.expect(target).toHaveCount(2)` and friends: assertions that look again until they hold, so a test does not need polling loops around `count`, `text`
// and `value`. The page answers one `inspect` call per try (see `runPageAction`); the comparing is done here.

import type { InspectedTarget, PageTarget } from "./page-actions";
import { sleep } from "./sleep";

type Matcher = string | RegExp;

export interface PageExpectOptions {
  /** How long to keep looking, in milliseconds. Default: 4000. */
  timeoutMs?: number;
}

export interface PageAssertions {
  /** The same assertions, true when the opposite holds (also retried): `await page.expect("#spinner").not.toBeVisible()`. */
  not: PageAssertions;
  /** Exactly one element matches and it is visible. */
  toBeVisible(): Promise<void>;
  /** No element matches, or the only one is not visible. */
  toBeHidden(): Promise<void>;
  /** This many elements match (hidden ones count). */
  toHaveCount(count: number): Promise<void>;
  /**
   * The text of the element is this (the whole text, whitespace tidied; a RegExp is tested against it). With an array, the elements the target finds have exactly these
   * texts, in order.
   */
  toHaveText(text: Matcher | Matcher[]): Promise<void>;
  /** The text of the element contains this (or matches the RegExp). */
  toContainText(text: Matcher): Promise<void>;
  /** The value of the field is this (or matches the RegExp). */
  toHaveValue(value: Matcher): Promise<void>;
  /** The element has the attribute; with a value, that value (or a match for the RegExp). */
  toHaveAttribute(name: string, value?: Matcher): Promise<void>;
  /** The element has the focus. */
  toBeFocused(): Promise<void>;
  toBeEnabled(): Promise<void>;
  toBeDisabled(): Promise<void>;
  /** A checkbox or radio button is checked (or not, with `false`). */
  toBeChecked(checked?: boolean): Promise<void>;
}

type Inspect = (target: PageTarget, attr?: string) => Promise<InspectedTarget>;

const shows = (m: Matcher) => (typeof m === "string" ? JSON.stringify(m) : String(m));
const same = (actual: string | null, wanted: Matcher, whole: boolean) =>
  actual !== null && (typeof wanted === "string" ? (whole ? actual === wanted.replace(/\s+/g, " ").trim() : actual.includes(wanted)) : wanted.test(actual));

export function createExpect(inspect: Inspect, describeTarget: (target: PageTarget) => string) {
  return (target: PageTarget, options?: PageExpectOptions): PageAssertions => {
    const timeoutMs = options?.timeoutMs ?? 4000;
    const build = (negate: boolean): PageAssertions => {
      /**
       * `check` says whether the picture shows what is expected, and what to report if not. For a single-element matcher it is only asked when exactly one element
       * matched (several are an error at once, as for the actions).
       */
      const assert = async (
        expectation: string,
        check: (seen: InspectedTarget) => { ok: boolean; actual: string },
        options2: { attr?: string; single?: boolean; emptyIs?: boolean } = {},
      ) => {
        const deadline = Date.now() + timeoutMs;
        let last: string;
        for (;;) {
          const seen = await inspect(target, options2.attr);
          const explicitNth = typeof target === "object" && target.nth !== undefined;
          if (options2.single !== false && seen.count > 1 && !explicitNth) {
            throw new Error(`[extkit test] ${describeTarget(target)} found ${seen.count} elements, so "${expectation}" cannot say which one. Narrow the target or choose one with nth.`);
          }
          let verdict: { ok: boolean; actual: string };
          if (options2.single !== false && seen.count === 0) verdict = { ok: options2.emptyIs === true, actual: "no element" };
          else verdict = check(seen);
          last = verdict.actual;
          if (verdict.ok !== negate) return;
          if (Date.now() >= deadline) {
            throw new Error(`[extkit test] Expected ${describeTarget(target)} ${negate ? "not " : ""}${expectation}, but ${negate ? "it did" : `it was ${last}`} (after ${timeoutMs} ms).`);
          }
          await sleep(50);
        }
      };
      const first = (seen: InspectedTarget) => seen.items[0]!;
      return {
        get not() {
          return build(!negate);
        },
        toBeVisible: () => assert("to be visible", (s) => ({ ok: first(s).visible, actual: "hidden" })),
        toBeHidden: () => assert("to be hidden", (s) => ({ ok: !first(s).visible, actual: "visible" }), { emptyIs: true }),
        toHaveCount: (count) => assert(`to have ${count} element(s)`, (s) => ({ ok: s.count === count, actual: `${s.count} element(s)` }), { single: false }),
        toHaveText: (text) =>
          Array.isArray(text)
            ? assert(`to have the texts ${text.map(shows).join(", ")}`, (s) => ({ ok: s.items.length === text.length && s.items.every((item, i) => same(item.text, text[i]!, true)), actual: s.items.map((i) => JSON.stringify(i.text)).join(", ") || "empty" }), { single: false })
            : assert(`to have the text ${shows(text)}`, (s) => ({ ok: same(first(s).text, text, true), actual: JSON.stringify(first(s).text) })),
        toContainText: (text) => assert(`to contain the text ${shows(text)}`, (s) => ({ ok: same(first(s).text, text, false), actual: JSON.stringify(first(s).text) })),
        toHaveValue: (value) => assert(`to have the value ${shows(value)}`, (s) => ({ ok: first(s).value !== null && (typeof value === "string" ? first(s).value === value : value.test(first(s).value!)), actual: JSON.stringify(first(s).value) })),
        toHaveAttribute: (name, value) =>
          assert(
            `to have the attribute ${name}${value === undefined ? "" : `=${shows(value)}`}`,
            (s) => ({ ok: first(s).attr !== null && (value === undefined || (typeof value === "string" ? first(s).attr === value : value.test(first(s).attr!))), actual: first(s).attr === null ? "without it" : JSON.stringify(first(s).attr) }),
            { attr: name },
          ),
        toBeFocused: () => assert("to be focused", (s) => ({ ok: first(s).focused, actual: "not focused" })),
        toBeEnabled: () => assert("to be enabled", (s) => ({ ok: first(s).enabled, actual: "disabled" })),
        toBeDisabled: () => assert("to be disabled", (s) => ({ ok: !first(s).enabled, actual: "enabled" })),
        toBeChecked: (checked = true) => assert(checked ? "to be checked" : "to be unchecked", (s) => ({ ok: first(s).checked === checked, actual: first(s).checked === null ? "not a checkbox" : first(s).checked ? "checked" : "unchecked" })),
      };
    };
    return build(false);
  };
}
