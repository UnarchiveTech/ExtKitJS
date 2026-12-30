// The fake clock of a page, run here against a stand-in for the page's globals.
import { expect, test } from "bun:test";
import { fakeClockSource, installFakeClock } from "../src/testing/fake-clock";

function pageGlobals() {
  const g: Record<string, any> = {
    Date,
    setTimeout,
    setInterval,
    clearTimeout,
    clearInterval,
    queueMicrotask,
    performance: { now: () => performance.now() },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };
  return g;
}

const START = Date.UTC(2026, 0, 1);

test("time stands still until it is moved, and Date, performance.now and new Date() follow it", () => {
  const g = pageGlobals();
  const clock = installFakeClock({ now: START, run: false }, g);
  expect(g.Date.now()).toBe(START);
  expect(new g.Date().getTime()).toBe(START);
  expect(new g.Date(2020, 0, 1).getFullYear()).toBe(2020); // dates with arguments are real dates
  expect(g.Date.UTC(2000, 0, 1)).toBe(Date.UTC(2000, 0, 1));
  expect(new g.Date() instanceof Date).toBe(true);
  const before = g.performance.now();
  clock.tick(5000);
  expect(g.Date.now()).toBe(START + 5000);
  expect(g.performance.now() - before).toBeCloseTo(5000, 6); // a float: the real clock's value is added
  clock.set(START + 1_000_000);
  expect(clock.now()).toBe(START + 1_000_000);
});

test("timers run in order, each at its own time, and a minute passes at once", () => {
  const g = pageGlobals();
  const clock = installFakeClock({ now: START, run: false }, g);
  const log: string[] = [];
  g.setTimeout(() => log.push(`b@${g.Date.now() - START}`), 200);
  g.setTimeout(() => log.push(`a@${g.Date.now() - START}`), 100);
  g.setTimeout((x: string) => log.push(`c:${x}`), 100, "args");
  const every = g.setInterval(() => log.push(`i@${g.Date.now() - START}`), 25_000);
  expect(clock.pending()).toBe(4);
  expect(clock.tick(60_000)).toBe(5); // a, c, b and the interval twice (25 s, 50 s)
  expect(log).toEqual(["a@100", "c:args", "b@200", "i@25000", "i@50000"]);
  g.clearInterval(every);
  expect(clock.pending()).toBe(0);
  expect(g.Date.now()).toBe(START + 60_000);
});

test("a timer that sets another timer inside the tick is run in the same tick; clearTimeout cancels", () => {
  const g = pageGlobals();
  const clock = installFakeClock({ now: START, run: false }, g);
  const log: string[] = [];
  g.setTimeout(() => { log.push("first"); g.setTimeout(() => log.push("second"), 10); }, 10);
  const cancelled = g.setTimeout(() => log.push("never"), 5);
  g.clearTimeout(cancelled);
  clock.tick(100);
  expect(log).toEqual(["first", "second"]);
  // A timer set from outside is measured from the time it was set.
  g.setTimeout(() => log.push("later"), 50);
  clock.tick(49);
  expect(log).not.toContain("later");
  clock.tick(1);
  expect(log).toContain("later");
});

test("an error in a timer does not stop the others", async () => {
  const g = pageGlobals();
  const clock = installFakeClock({ now: START, run: false }, g);
  const log: string[] = [];
  const reported: unknown[] = [];
  g.queueMicrotask = (fn: () => void) => { try { fn(); } catch (e) { reported.push(e); } };
  g.setTimeout(() => { throw new Error("in the page"); }, 1);
  g.setTimeout(() => log.push("still runs"), 2);
  clock.tick(10);
  expect(log).toEqual(["still runs"]);
  expect(String(reported[0])).toContain("in the page");
});

test("requestAnimationFrame is a timer of about a frame, and a string callback is refused", () => {
  const g = pageGlobals();
  const clock = installFakeClock({ now: START, run: false }, g);
  const frames: number[] = [];
  g.requestAnimationFrame((t: number) => frames.push(Math.round(t)));
  clock.tick(16);
  expect(frames).toHaveLength(1);
  expect(() => g.setTimeout("alert(1)", 1)).toThrow("functions only");
});

test("while it runs, real time moves the clock; pause stops that and tick still works; installing twice changes nothing", async () => {
  const g = pageGlobals();
  const clock = installFakeClock({ now: START }, g);
  await Bun.sleep(80);
  expect(clock.now() - START).toBeGreaterThan(30);
  clock.pause();
  const frozen = clock.now();
  await Bun.sleep(50);
  expect(clock.now()).toBe(frozen);
  clock.tick(1000);
  expect(clock.now()).toBe(frozen + 1000);
  clock.resume();
  await Bun.sleep(50);
  expect(clock.now()).toBeGreaterThan(frozen + 1000);
  clock.pause();
  expect(installFakeClock({ now: 5 }, g)).toBe(clock);
});

test("the text written to a page installs the same clock", () => {
  const source = fakeClockSource({ now: START, run: false });
  expect(source).toContain(`"now":${START}`);
  const g = pageGlobals();
  // The source is "(function...)(options);": run it against the stand-in by naming the stand-in globalThis.
  const run = new Function("globalThis", source);
  run(g);
  expect(g.__extkitClock.now()).toBe(START);
  expect(g.Date.now()).toBe(START);
});
