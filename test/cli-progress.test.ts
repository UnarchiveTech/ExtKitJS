import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { canAnimate, createProgressBar, createSpinner, formatBytes, renderBar } from "../src/cli/progress";

const CLEAR = "\r\x1b[2K";

describe("canAnimate", () => {
  test("a terminal can, a pipe cannot", () => {
    expect(canAnimate({ isTTY: true }, {})).toBe(true);
    expect(canAnimate({ isTTY: false }, {})).toBe(false);
    expect(canAnimate({}, {})).toBe(false);
  });

  test("CI and a dumb terminal cannot, even on a terminal", () => {
    expect(canAnimate({ isTTY: true }, { CI: "true" })).toBe(false);
    expect(canAnimate({ isTTY: true }, { TERM: "dumb" })).toBe(false);
    expect(canAnimate({ isTTY: true }, { TERM: "xterm-256color" })).toBe(true);
  });
});

describe("formatBytes", () => {
  test("picks B, KB or MB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1048576)).toBe("1.0 MB");
    expect(formatBytes(157286400)).toBe("150.0 MB");
  });
});

describe("renderBar", () => {
  test("is always the same width, whatever the fraction", () => {
    for (const f of [0, 0.01, 0.1, 0.5, 0.99, 1, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(renderBar(f, 24).length).toBe(26);
      expect(renderBar(f, 10).length).toBe(12);
    }
  });

  test("starts empty, ends full, and grows in between", () => {
    expect(renderBar(0, 10)).toBe("[          ]");
    expect(renderBar(1, 10)).toBe("[==========]");
    expect(renderBar(0.5, 10)).toBe("[====>     ]");
    const fills = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => (renderBar(f, 20).match(/=|>/g) ?? []).length);
    expect(fills).toEqual([...fills].sort((a, b) => a - b));
    expect(new Set(fills).size).toBe(fills.length);
  });

  test("bad numbers draw an empty bar instead of throwing", () => {
    expect(renderBar(Number.NaN, 10)).toBe("[          ]");
    expect(renderBar(-3, 10)).toBe("[          ]");
    expect(renderBar(7, 10)).toBe("[==========]");
  });
});

describe("createProgressBar", () => {
  const harness = (animate: boolean) => {
    const out: string[] = [];
    let t = 0;
    const bar = createProgressBar({ animate, write: (s) => void out.push(s), columns: 80, now: () => t });
    return { bar, out, at: (ms: number) => void (t = ms) };
  };

  test("prints nothing when it is not animating", () => {
    const { bar, out } = harness(false);
    bar.update(5, 10);
    bar.update(10, 10);
    bar.done();
    expect(out).toEqual([]);
  });

  test("redraws one line with the percent and sizes, and ends it with a newline", () => {
    const { bar, out, at } = harness(true);
    at(1000);
    bar.update(50 * 1048576, 100 * 1048576);
    expect(out).toHaveLength(1);
    expect(out[0]!.startsWith(CLEAR)).toBe(true);
    expect(out[0]).toContain(" 50%");
    expect(out[0]).toContain("50.0 MB / 100.0 MB");
    expect(out[0]).toContain(renderBar(0.5));
    bar.done();
    expect(out.at(-1)).toBe("\n");
    bar.done();
    expect(out.filter((s) => s === "\n")).toHaveLength(1);
  });

  test("limits redraws to about ten a second, but always draws the last one", () => {
    const { bar, out, at } = harness(true);
    at(1000);
    bar.update(10, 100);
    at(1050);
    bar.update(20, 100);
    expect(out).toHaveLength(1);
    at(1100);
    bar.update(30, 100);
    expect(out).toHaveLength(2);
    at(1110);
    bar.update(100, 100);
    expect(out).toHaveLength(3);
    expect(out.at(-1)).toContain("100%");
  });

  test("an unknown total (0) draws nothing, and done() with nothing drawn prints nothing", () => {
    const { bar, out } = harness(true);
    bar.update(500, 0);
    bar.done();
    expect(out).toEqual([]);
  });

  test("a line wider than the terminal is cut, because a wrapped line cannot be redrawn", () => {
    const out: string[] = [];
    const bar = createProgressBar({ animate: true, write: (s) => void out.push(s), columns: 30, now: () => 0 });
    bar.update(1, 2);
    expect(out[0]!.slice(CLEAR.length).length).toBeLessThan(30);
  });
});

describe("createSpinner", () => {
  const harness = (options: { animate: boolean; unicode?: boolean; columns?: number }) => {
    const out: string[] = [];
    let t = 0;
    let tick: (() => void) | undefined;
    let cancelled = 0;
    let scheduled = 0;
    const spinner = createSpinner({
      animate: options.animate,
      write: (s) => void out.push(s),
      columns: options.columns ?? 80,
      now: () => t,
      unicode: options.unicode ?? true,
      schedule: (fn) => {
        scheduled++;
        tick = fn;
        return () => void cancelled++;
      },
    });
    return { spinner, out, at: (ms: number) => void (t = ms), tick: () => tick?.(), cancelled: () => cancelled, scheduled: () => scheduled };
  };

  test("prints nothing and schedules nothing when it is not animating", () => {
    const h = harness({ animate: false });
    h.spinner.start("work");
    h.spinner.update("more work");
    h.spinner.stop();
    expect(h.out).toEqual([]);
    expect(h.scheduled()).toBe(0);
  });

  test("draws a frame at once, then a new frame on every tick", () => {
    const h = harness({ animate: true });
    h.spinner.start("Building");
    expect(h.out).toHaveLength(1);
    expect(h.out[0]).toBe(`${CLEAR}⠋ Building`);
    h.tick();
    h.tick();
    expect(h.out[1]).toBe(`${CLEAR}⠙ Building`);
    expect(h.out[2]).toBe(`${CLEAR}⠹ Building`);
  });

  test("uses plain ASCII frames when Unicode is off", () => {
    const h = harness({ animate: true, unicode: false });
    h.spinner.start("x");
    h.tick();
    h.tick();
    h.tick();
    h.tick();
    expect(h.out.map((s) => s.slice(CLEAR.length)[0])).toEqual(["|", "/", "-", "\\", "|"]);
    expect(h.out.join("")).not.toMatch(/[^\x00-\x7f]/);
  });

  test("update() changes the label on the next frame, keeps the clock, and does not draw by itself", () => {
    const h = harness({ animate: true });
    h.at(0);
    h.spinner.start("Step one");
    h.at(1500);
    h.spinner.update("Step two");
    expect(h.out).toHaveLength(1);
    h.at(2500);
    h.tick();
    expect(h.out[1]).toBe(`${CLEAR}⠙ Step two 2s`);
  });

  test("shows seconds only after the first one", () => {
    const h = harness({ animate: true });
    h.at(0);
    h.spinner.start("w");
    h.at(900);
    h.tick();
    expect(h.out[1]).not.toMatch(/\ds$/);
    h.at(61000);
    h.tick();
    expect(h.out[2]).toMatch(/ 61s$/);
  });

  test("starting twice does not start a second timer", () => {
    const h = harness({ animate: true });
    h.spinner.start("a");
    h.spinner.start("b");
    expect(h.scheduled()).toBe(1);
    h.tick();
    expect(h.out.at(-1)).toContain("b");
  });

  test("stop() erases the line and the timer, is safe to repeat, and is safe before start()", () => {
    const h = harness({ animate: true });
    h.spinner.stop();
    expect(h.out).toEqual([]);
    h.spinner.start("w");
    h.spinner.stop();
    expect(h.out.at(-1)).toBe(CLEAR);
    expect(h.cancelled()).toBe(1);
    const n = h.out.length;
    h.spinner.stop();
    expect(h.out).toHaveLength(n);
    expect(h.cancelled()).toBe(1);
  });

  test("can start again after a stop", () => {
    const h = harness({ animate: true });
    h.spinner.start("one");
    h.spinner.stop();
    h.spinner.start("two");
    expect(h.scheduled()).toBe(2);
    expect(h.out.at(-1)).toContain("two");
  });

  test("a label longer than the terminal is cut", () => {
    const h = harness({ animate: true, columns: 20 });
    h.spinner.start("a very long label that cannot fit on one line");
    expect(h.out[0]!.slice(CLEAR.length).length).toBeLessThan(20);
  });

  test("the default timer does not keep the process alive", async () => {
    const proc = Bun.spawn(
      [
        "bun",
        "-e",
        `import { createSpinner } from ${JSON.stringify(join(import.meta.dir, "..", "src", "cli", "progress.ts"))};
         const s = createSpinner({ animate: true, write: () => {}, intervalMs: 20 });
         s.start("never stopped");`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const timeout = setTimeout(() => proc.kill(), 8000);
    const code = await proc.exited;
    clearTimeout(timeout);
    // It exits by itself (0). A timer that kept the process alive would have been killed by the timeout instead.
    expect(code).toBe(0);
  });
});
