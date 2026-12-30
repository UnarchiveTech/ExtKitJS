import { expect, test } from "bun:test";
import type { InspectedTarget } from "../src/testing/page-actions";
import { createExpect } from "../src/testing/page-expect";

const item = (over: Partial<InspectedTarget["items"][number]> = {}) => ({ text: "Saved", value: "ada", attr: null, focused: false, enabled: true, checked: null, visible: true, ...over });

/** A page that changes: each call to `inspect` shows the next picture (the last one stays). */
function pageOf(...pictures: InspectedTarget[]) {
  let i = 0;
  const calls: Array<string | undefined> = [];
  const inspect = async (_t: unknown, attr?: string) => {
    calls.push(attr);
    return pictures[Math.min(i++, pictures.length - 1)]!;
  };
  const assertions = createExpect(inspect as never, (t) => (typeof t === "string" ? t : JSON.stringify(t)));
  return { page: assertions, calls };
}
const one = (over = {}): InspectedTarget => ({ count: 1, items: [item(over)] });
const none: InspectedTarget = { count: 0, items: [] };

test("an assertion looks again until it holds", async () => {
  const { page, calls } = pageOf(none, none, one());
  await page("#x", { timeoutMs: 2000 }).toBeVisible();
  expect(calls.length).toBe(3);
});

test("a failure says what was expected and what was seen, after the time", async () => {
  const { page } = pageOf(one({ text: "Saving" }));
  await expect(page("#x", { timeoutMs: 120 }).toHaveText("Saved")).rejects.toThrow('Expected #x to have the text "Saved", but it was "Saving" (after 120 ms).');
  await expect(page("#x", { timeoutMs: 100 }).toBeHidden()).rejects.toThrow("to be hidden, but it was visible");
});

test("not asks for the opposite and is retried too", async () => {
  const { page } = pageOf(one(), one(), none);
  await page("#spinner", { timeoutMs: 2000 }).not.toBeVisible();
  const { page: p2 } = pageOf(one());
  await expect(p2("#x", { timeoutMs: 100 }).not.toBeVisible()).rejects.toThrow("not to be visible, but it did");
});

test("count, text lists, contain, value, attribute, focus, enabled and checked", async () => {
  const two: InspectedTarget = { count: 2, items: [item({ text: "A" }), item({ text: "B" })] };
  await pageOf(two).page("li").toHaveCount(2);
  await pageOf(two).page("li").toHaveText(["A", /^B$/]);
  await expect(pageOf(two).page("li", { timeoutMs: 100 }).toHaveText(["A"])).rejects.toThrow('to have the texts "A"');
  await pageOf(one({ text: "Saved Ada" })).page("p").toContainText("Ada");
  await pageOf(one({ text: "Saved Ada" })).page("p").toHaveText(/^Saved/);
  await pageOf(one({ value: "ada" })).page("input").toHaveValue(/^a/);
  const withAttr = pageOf(one({ attr: "true" }));
  await withAttr.page("button").toHaveAttribute("aria-expanded", "true");
  expect(withAttr.calls[0]).toBe("aria-expanded");
  await pageOf(one({ attr: null })).page("button").not.toHaveAttribute("aria-expanded");
  await pageOf(one({ focused: true })).page("input").toBeFocused();
  await pageOf(one({ enabled: false })).page("button").toBeDisabled();
  await pageOf(one()).page("button").toBeEnabled();
  await pageOf(one({ checked: true })).page("input").toBeChecked();
  await pageOf(one({ checked: false })).page("input").toBeChecked(false);
});

test("a single-element assertion on several elements is an error at once, unless nth chose one", async () => {
  const two: InspectedTarget = { count: 2, items: [item(), item()] };
  await expect(pageOf(two).page("li", { timeoutMs: 5000 }).toBeVisible()).rejects.toThrow("found 2 elements");
  await pageOf(one()).page({ css: "li", nth: 1 }, { timeoutMs: 200 }).toBeVisible();
});

test("the page types are exported from the package root", () => {
  // A type-only check: it compiles when PageTarget and the others are exported from the root index.
  const target: import("../src").PageTarget = { role: "button", name: "Save", nth: 0 };
  expect(target).toEqual({ role: "button", name: "Save", nth: 0 });
});
