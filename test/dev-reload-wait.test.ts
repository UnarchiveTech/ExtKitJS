import { expect, test } from "bun:test";
import { waitForInjections } from "../src/dev/reload-wait";

test("waits only until the worker reports an injection, then a short settle", async () => {
  let count = 0;
  setTimeout(() => count++, 40);
  const r = await waitForInjections(() => count, 0, { maxMs: 1500, settleMs: 20, pollMs: 5 });
  expect(r.reported).toBe(true);
  expect(r.waitedMs).toBeLessThan(400);
});

test("gives up after the maximum when nothing is reported", async () => {
  const r = await waitForInjections(() => 0, 0, { maxMs: 60, settleMs: 20, pollMs: 5 });
  expect(r.reported).toBe(false);
  expect(r.waitedMs).toBeGreaterThanOrEqual(55);
  expect(r.waitedMs).toBeLessThan(400);
});

test("an injection already counted before the send does not end the wait", async () => {
  const r = await waitForInjections(() => 3, 3, { maxMs: 50, settleMs: 0, pollMs: 5 });
  expect(r.reported).toBe(false);
});
