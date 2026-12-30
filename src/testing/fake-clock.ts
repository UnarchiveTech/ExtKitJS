// A fake clock for the pages of a test: `Date`, `setTimeout`, `setInterval`, `requestAnimationFrame` and `performance.now` run on a time the test controls, so a wait of a
// minute (a debounce, a retry, a countdown) takes no time. `installFakeClock` is plain JavaScript that uses nothing of this file: it is written to a page as text (as an
// init script) and it is also called directly in the unit tests.

export interface FakeClockOptions {
  /** The time the page starts at, in milliseconds since 1970 (default: the time of the real clock when the page loads). */
  now?: number | undefined;
  /** True (default): time moves at the real speed from `now`, and `tick` jumps ahead. False: time stands still until `tick`. */
  run?: boolean | undefined;
}

export interface FakeClock {
  /** Moves time forward by `ms`, running the timers that fall due, in order, each at its own time. Gives how many ran. */
  tick(ms: number): number;
  /** Sets what `Date` says without running any timer (the clock keeps its pending timers, which are then measured from the new time). */
  set(now: number): void;
  now(): number;
  /** How many timers are waiting. */
  pending(): number;
  /** Stops time moving by itself; `tick` still works. */
  pause(): void;
  /** Lets time move at the real speed again. */
  resume(): void;
}

/** The function that is written to a page. It must not use anything but its own arguments and the page's globals. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the page's globals are untyped
type Globals = Record<string, any>;
export function installFakeClock(options: FakeClockOptions, g: Globals = globalThis as unknown as Globals): FakeClock {
  if (g.__extkitClock) return g.__extkitClock as FakeClock;
  const RealDate = g.Date as DateConstructor;
  const realSetInterval = g.setInterval.bind(g) as (fn: () => void, ms: number) => unknown;
  const realClearInterval = g.clearInterval.bind(g) as (handle: unknown) => void;
  const realPerformanceNow = g.performance.now.bind(g.performance) as () => number; // taken before `performance.now` is replaced
  const realNow = () => realPerformanceNow();
  const perfBase = realNow();
  const start = options.now !== undefined ? options.now : RealDate.now();
  let now = start;
  let running = options.run !== false;
  let lastReal = realNow();
  let nextId = 1;
  type Timer = { id: number; at: number; fn: (...a: unknown[]) => void; args: unknown[]; every: number | undefined };
  const timers = new Map<number, Timer>();

  const add = (fn: unknown, ms: unknown, args: unknown[], every: boolean): number => {
    // (A string as the callback, which a page may still pass, is not supported: it would need eval.)
    if (typeof fn !== "function") throw new TypeError("The fake clock runs functions only: a string cannot be passed to setTimeout or setInterval here.");
    const callback = fn as (...a: unknown[]) => void;
    const delay = Math.max(0, Number(ms) || 0);
    const id = nextId++;
    timers.set(id, { id, at: now + delay, fn: callback, args, every: every ? Math.max(1, delay) : undefined });
    return id;
  };
  const remove = (id: unknown) => void timers.delete(Number(id));

  const runDue = (until: number): number => {
    let ran = 0;
    for (;;) {
      let next: Timer | undefined;
      for (const t of timers.values()) if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      if (!next) break;
      now = Math.max(now, next.at);
      if (next.every !== undefined) next.at += next.every;
      else timers.delete(next.id);
      ran++;
      try {
        next.fn(...next.args);
      } catch (error) {
        // An error in a timer is reported where the page would see it, not here: it must not stop the other timers.
        g.queueMicrotask(() => { throw error; });
      }
    }
    return ran;
  };

  const tick = (ms: number): number => {
    const until = now + Math.max(0, Number(ms) || 0);
    const ran = runDue(until);
    now = until;
    return ran;
  };

  function FakeDate(this: unknown, ...args: unknown[]): unknown {
    if (!(this instanceof FakeDate)) return new RealDate(now).toString();
    return args.length === 0 ? new RealDate(now) : new (RealDate as unknown as new (...a: unknown[]) => Date)(...args);
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = () => now;
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;

  g.Date = FakeDate;
  g.setTimeout = (fn: unknown, ms?: unknown, ...args: unknown[]) => add(fn, ms, args, false);
  g.setInterval = (fn: unknown, ms?: unknown, ...args: unknown[]) => add(fn, ms, args, true);
  g.clearTimeout = remove;
  g.clearInterval = remove;
  if (typeof g.requestAnimationFrame === "function") {
    g.requestAnimationFrame = (fn: (t: number) => void) => add(() => fn(g.performance.now()), 16, [], false);
    g.cancelAnimationFrame = remove;
  }
  g.performance.now = () => perfBase + (now - start);

  // Real time moves the clock while it runs; the driver itself uses the real interval, taken before it was replaced. It only exists while the clock runs.
  let driver: unknown;
  const startDriver = () => {
    if (driver !== undefined) return;
    driver = realSetInterval(() => {
      const t = realNow();
      if (running) tick(t - lastReal);
      lastReal = t;
    }, 10);
    (driver as { unref?: () => void } | undefined)?.unref?.();
  };
  const stopDriver = () => {
    if (driver !== undefined) realClearInterval(driver);
    driver = undefined;
  };
  if (running) startDriver();

  const clock: FakeClock = {
    tick,
    set: (to) => void (now = Number(to)),
    now: () => now,
    pending: () => timers.size,
    pause: () => {
      running = false;
      stopDriver();
    },
    resume: () => {
      lastReal = realNow();
      running = true;
      startDriver();
    },
  };
  Object.defineProperty(g, "__extkitClock", { value: clock, configurable: true });
  return clock;
}

/** The text of an init script that installs the clock in a page. */
export function fakeClockSource(options: FakeClockOptions): string {
  return `(${installFakeClock.toString()})(${JSON.stringify({ now: options.now, run: options.run })});`;
}

type Evaluate = <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>;

/** What a test can do with the fake clock of a page (see `ext.installClock`). */
export interface PageClock {
  /** Moves time forward by `ms`, running the timers that fall due, in order. Gives how many ran. */
  tick(ms: number): Promise<number>;
  /** Sets what `Date` says, without running timers. */
  set(time: number | Date): Promise<void>;
  /** The fake time now, in milliseconds since 1970. */
  now(): Promise<number>;
  /** How many timers are waiting. */
  pending(): Promise<number>;
  /** Stops time moving by itself (`tick` still works). */
  pause(): Promise<void>;
  /** Lets time move at the real speed again. */
  resume(): Promise<void>;
}

export function createPageClock(evaluate: Evaluate): PageClock {
  const call = <T,>(method: keyof FakeClock, arg?: number): Promise<T> =>
    evaluate(
      (m: string, a: number | undefined) => {
        const clock = (globalThis as unknown as { __extkitClock?: Record<string, (x?: number) => unknown> }).__extkitClock;
        if (!clock) throw new Error("This page has no fake clock: call ext.installClock() before ext.openPage().");
        return clock[m]!(a) as unknown;
      },
      method,
      arg,
    ) as Promise<T>;
  return {
    tick: (ms) => call<number>("tick", ms),
    set: async (time) => void (await call<void>("set", time instanceof Date ? time.getTime() : time)),
    now: () => call<number>("now"),
    pending: () => call<number>("pending"),
    pause: async () => void (await call<void>("pause")),
    resume: async () => void (await call<void>("resume")),
  };
}
