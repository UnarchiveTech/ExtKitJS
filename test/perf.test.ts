import { expect, test } from "bun:test";
import { comparePerf, formatPerfReport, median, runPerf, summarizeSamples } from "../src/quality/perf";

test("median takes the middle value, so one slow run does not move it", () => {
  expect(median([])).toBeUndefined();
  expect(median([5, 1, 3])).toBe(3);
  expect(median([10, 20, 30, 1000])).toBe(25);
});

test("a baseline comparison reports the change in ms and percent, slower as positive", () => {
  const base = summarizeSamples("/b", [{ backgroundMs: 10, pageMs: 100, page: "popup" }]);
  const act = summarizeSamples("/a", [{ backgroundMs: 18, pageMs: 90, page: "popup" }]);
  const [bg, page] = comparePerf(base, act);
  expect(bg).toMatchObject({ metric: "background", deltaMs: 8, deltaPercent: 80 });
  expect(page).toMatchObject({ metric: "page", deltaMs: -10, deltaPercent: -10 });
});

test("runPerf measures both builds the given number of times and formats one report", async () => {
  const calls: string[] = [];
  const report = await runPerf("/actual", {
    baseline: "/baseline",
    runs: 3,
    measure: async (dir) => {
      calls.push(dir);
      return dir.includes("baseline") ? { backgroundMs: 10, pageMs: 50, page: "popup" } : { backgroundMs: 15, pageMs: 50, page: "popup" };
    },
  });
  // A resolved path ends in a backslash-separated name on Windows.
  expect(calls.filter((d) => /[\\/]actual$/.test(d))).toHaveLength(3);
  expect(calls.filter((d) => /[\\/]baseline$/.test(d))).toHaveLength(3);
  const text = formatPerfReport(report);
  expect(text).toContain("background against baseline: 10.0 ms -> 15.0 ms (+5.0 ms, +50%)");
  expect(text).toContain("popup load: 50.0 ms");
});

test("a build with no background or page shows n/a instead of a made-up number", async () => {
  const report = await runPerf("/x", { runs: 1, measure: async () => ({}) });
  expect(formatPerfReport(report)).toContain("background start: n/a");
});
