import { expect, test } from "bun:test";
import { createDevReloadSnippet } from "../src/dev/snippets";

test("the worker says when no tab matched, so the dev server does not wait for an injection", () => {
  const text = createDevReloadSnippet(5173);
  expect(text).toContain('kind: "content-injection-skipped"');
  expect(text).toContain("tabs.length === 0");
});
