// A browser or a tab that has just started can refuse the first connection; the runner tries again before it reports a failure.
import { expect, test } from "bun:test";
import { retryAttempts } from "../src/testing/retry";

const noWait = async () => undefined;

test("it returns the first success, and does not wait when the first attempt works", async () => {
  const waits: number[] = [];
  let calls = 0;
  const out = await retryAttempts(async () => ++calls, { sleep: async (ms) => void waits.push(ms) });
  expect(out).toBe(1);
  expect(waits).toEqual([]);
});

test("it tries again after a failure, with growing waits, until an attempt works", async () => {
  const waits: number[] = [];
  let calls = 0;
  const out = await retryAttempts(
    async () => {
      if (++calls < 4) throw new Error(`refused ${calls}`);
      return "connected";
    },
    { delaysMs: [10, 20, 40, 80], sleep: async (ms) => void waits.push(ms) },
  );
  expect(out).toBe("connected");
  expect(calls).toBe(4);
  expect(waits).toEqual([10, 20, 40]);
});

test("when every attempt fails, the last error is thrown after one more attempt than there are waits", async () => {
  let calls = 0;
  await expect(
    retryAttempts(
      async () => {
        throw new Error(`refused ${++calls}`);
      },
      { delaysMs: [1, 1, 1], sleep: noWait },
    ),
  ).rejects.toThrow("refused 4");
  expect(calls).toBe(4);
});

test("a thrown value that is not an Error is wrapped", async () => {
  await expect(retryAttempts(async () => Promise.reject("plain text"), { delaysMs: [], sleep: noWait })).rejects.toThrow("plain text");
});
