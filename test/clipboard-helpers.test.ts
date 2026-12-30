import { expect, test } from "bun:test";
import { createClipboardHelpers } from "../src/testing/clipboard-helpers";

test("read and write go through the page, and a refusal names the permission to add", async () => {
  const seen: string[] = [];
  const answer = (res: unknown) => (async (expression: string) => (seen.push(expression), res)) as never;
  const ok = createClipboardHelpers(answer({ ok: true, text: "hello" }), answer({ ok: true, text: "hello" }));
  expect(await ok.read()).toBe("hello");
  await ok.write('say "hi"');
  expect(seen[1]).toContain(JSON.stringify('say "hi"'));
  const refused = createClipboardHelpers(answer({}), answer({ ok: false, error: "NotAllowedError: denied" }));
  await expect(refused.read()).rejects.toThrow('needs the "clipboardRead" permission');
  await expect(refused.write("x")).rejects.toThrow('"clipboardWrite"');
});
