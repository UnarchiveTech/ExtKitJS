import { expect, test } from "bun:test";
import { defaultMax, mayStart } from "../scripts/adaptive-runner";

test("one file always runs, more only while there is room and the machine is not busy", () => {
  expect(mayStart(0, 4, 99, 8)).toBe(true); // busy, but nothing runs: go on
  expect(mayStart(1, 4, 2, 8)).toBe(true);
  expect(mayStart(4, 4, 0, 8)).toBe(false); // at the most
  expect(mayStart(2, 4, 7, 8)).toBe(false); // load 0.875 per CPU
  expect(mayStart(2, 4, 0, 8)).toBe(true); // no load average (Windows)
});

test("the most at once is half the CPUs between 1 and 4, or what EXTKIT_TEST_JOBS says", () => {
  expect(defaultMax(1, {})).toBe(1);
  expect(defaultMax(6, {})).toBe(3);
  expect(defaultMax(32, {})).toBe(4);
  expect(defaultMax(8, { EXTKIT_TEST_JOBS: "7" })).toBe(7);
  expect(defaultMax(8, { EXTKIT_TEST_JOBS: "x" })).toBe(4);
});
