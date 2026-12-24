/**
 * Animation for the two slow commands: a progress bar for `extkit install-browser` (a browser download) and a spinner for
 * `extkit safari --run` (an Xcode build). It draws only on a real terminal. In a pipe, in CI, under `TERM=dumb` or with
 * `--json` the caller passes `animate: false` and these helpers print nothing, so logs and JSON output stay as they were.
 *
 * Frames are plain ASCII on Windows (the legacy console cannot draw the Unicode ones) and Unicode elsewhere. The cursor is
 * never hidden, so nothing has to be restored when a command is interrupted: the only terminal state is the current line.
 */

/** True when `stream` is a terminal that can redraw a line: not a pipe, not CI, not a dumb terminal. */
export function canAnimate(stream: { isTTY?: boolean | undefined } = process.stderr, env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(stream.isTTY) && !env.CI && env.TERM !== "dumb";
}

const CLEAR_LINE = "\r\x1b[2K";
const UNICODE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ASCII_FRAMES = ["|", "/", "-", "\\"];

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** `[=====>    ]` for `fraction` (0 to 1) in `width` inner cells. Plain characters, so it draws everywhere. */
export function renderBar(fraction: number, width = 24): string {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  const filled = Math.round(f * width);
  if (filled >= width) return `[${"=".repeat(width)}]`;
  return `[${"=".repeat(Math.max(0, filled - 1))}${filled > 0 ? ">" : ""}${" ".repeat(width - Math.max(filled, 0))}]`;
}

export interface ProgressOptions {
  /** False makes every call a no-op. Use `canAnimate()` and your own `--json` check. */
  animate: boolean;
  write?: (text: string) => void;
  /** Terminal width, to keep a line from wrapping (wrapped lines cannot be redrawn). */
  columns?: number;
  now?: () => number;
}

const stderrWrite = (text: string) => void process.stderr.write(text);

function fit(line: string, columns: number): string {
  return line.length >= columns ? line.slice(0, Math.max(0, columns - 1)) : line;
}

export interface ProgressBar {
  /** Redraws the bar for `done` of `total` bytes. Redraws are limited to about ten a second. */
  update(done: number, total: number): void;
  /** Leaves the last state on screen and moves to a new line, if a bar is showing. */
  done(): void;
}

export function createProgressBar(options: ProgressOptions): ProgressBar {
  const { animate, write = stderrWrite, columns = process.stderr.columns || 80, now = () => performance.now() } = options;
  let drawn = false;
  let last = "";
  let lastAt = Number.NEGATIVE_INFINITY;
  return {
    update(done, total) {
      if (!animate || !(total > 0)) return;
      const finished = done >= total;
      if (!finished && now() - lastAt < 100) return;
      lastAt = now();
      const pct = String(Math.floor(Math.min(1, done / total) * 100)).padStart(3);
      last = fit(`  ${renderBar(done / total)} ${pct}%  ${formatBytes(Math.min(done, total))} / ${formatBytes(total)}`, columns);
      write(`${CLEAR_LINE}${last}`);
      drawn = true;
    },
    done() {
      if (!animate || !drawn) return;
      write("\n");
      drawn = false;
    },
  };
}

export interface Spinner {
  /** Starts (or restarts) the spinner with `label`. */
  start(label: string): void;
  /** Changes the label without restarting the elapsed time. */
  update(label: string): void;
  /** Erases the spinner line. Safe to call twice, and when it never started. */
  stop(): void;
}

export interface SpinnerOptions extends ProgressOptions {
  intervalMs?: number;
  unicode?: boolean;
  /** Runs `tick` every `ms` and returns a function that stops it. Tests pass their own. */
  schedule?: (tick: () => void, ms: number) => () => void;
}

function defaultSchedule(tick: () => void, ms: number): () => void {
  const id = setInterval(tick, ms);
  // A spinner must never keep a finished command alive.
  (id as unknown as { unref?: () => void }).unref?.();
  return () => clearInterval(id);
}

export function createSpinner(options: SpinnerOptions): Spinner {
  const {
    animate,
    write = stderrWrite,
    columns = process.stderr.columns || 80,
    now = () => performance.now(),
    intervalMs = 80,
    unicode = process.platform !== "win32",
    schedule = defaultSchedule,
  } = options;
  const frames = unicode ? UNICODE_FRAMES : ASCII_FRAMES;
  let cancel: (() => void) | undefined;
  let label = "";
  let startedAt = 0;
  let frame = 0;
  const draw = () => {
    const seconds = Math.floor((now() - startedAt) / 1000);
    write(`${CLEAR_LINE}${fit(`${frames[frame++ % frames.length]} ${label}${seconds >= 1 ? ` ${seconds}s` : ""}`, columns)}`);
  };
  return {
    start(next) {
      if (!animate) return;
      label = next;
      if (cancel) return;
      startedAt = now();
      frame = 0;
      draw();
      cancel = schedule(draw, intervalMs);
    },
    update(next) {
      if (!animate) return;
      label = next;
    },
    stop() {
      if (!animate || !cancel) return;
      cancel();
      cancel = undefined;
      write(CLEAR_LINE);
    },
  };
}
