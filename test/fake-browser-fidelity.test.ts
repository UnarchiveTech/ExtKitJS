import { expect, test } from "bun:test";
import { createFakeBrowserApi } from "../src/testing/fake-browser";

test("getMessage gives an empty string for an unknown name and fills $1 and $$", () => {
  const api = createFakeBrowserApi("id", { messages: { greet: "Hello $1, you have $2 items ($$5)" } });
  expect(api.i18n.getMessage("nope")).toBe("");
  expect(api.i18n.getMessage("greet", ["Ann", "3"])).toBe("Hello Ann, you have 3 items ($5)");
  expect(api.i18n.getMessage("greet", "Bo")).toBe("Hello Bo, you have  items ($5)");
});

test("sendMessage hands the listener a copy, and the sender a copy of the answer", async () => {
  const api = createFakeBrowserApi();
  const answer = { list: [1] };
  api.runtime.onMessage.addListener((msg, _s, send) => {
    (msg as { n: number }).n = 99;
    send(answer);
  });
  const sent = { n: 1 };
  const got = (await api.runtime.sendMessage(sent)) as { list: number[] };
  expect(sent.n).toBe(1);
  got.list.push(2);
  expect(answer.list).toEqual([1]);
});
