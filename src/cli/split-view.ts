// `extkit dev -b chrome,firefox --split`: one pane per browser instead of interleaved logs. Each browser runs as its own `extkit dev` process whose output
// goes to its pane; Tab moves between panes, the arrow keys and Page Up/Down scroll one, `f` gives one the whole screen, `q` or Ctrl-C stops everything.

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;

/** Text without colour codes and other escape sequences, and without control characters (a pane draws its own). */
export function plainText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(ANSI, "").replace(/\r/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/** The last lines a pane keeps, filled from the chunks a process prints (a line can arrive in pieces). */
export class PaneBuffer {
  readonly lines: string[] = [];
  private partial = "";
  constructor(private readonly max = 2000) {}

  write(chunk: string): void {
    const text = this.partial + chunk.replace(/\r\n/g, "\n");
    const parts = text.split("\n");
    this.partial = parts.pop() ?? "";
    for (const part of parts) this.lines.push(plainText(part));
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  /** All lines, including the one still being written. */
  all(): string[] {
    return this.partial ? [...this.lines, plainText(this.partial)] : this.lines;
  }
}

export interface PaneState {
  name: string;
  buffer: PaneBuffer;
  /** Lines scrolled up from the end (0 follows the newest line). */
  scroll: number;
  /** Set when the process of the pane has ended. */
  exited?: number | null | undefined;
}

export interface SplitLayout {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Side by side when the terminal is wide enough for every pane to have at least 40 columns, otherwise one above the other. */
export function layoutPanes(names: string[], cols: number, rows: number, maximized?: string): SplitLayout[] {
  const usableRows = Math.max(3, rows - 1); // the last row is the key help
  if (maximized && names.includes(maximized)) return [{ name: maximized, x: 0, y: 0, width: cols, height: usableRows }];
  const n = names.length;
  if (n === 0) return [];
  if (Math.floor(cols / n) >= 40) {
    const base = Math.floor(cols / n);
    return names.map((name, i) => ({ name, x: i * base, y: 0, width: i === n - 1 ? cols - base * (n - 1) : base, height: usableRows }));
  }
  const base = Math.floor(usableRows / n);
  return names.map((name, i) => ({ name, x: 0, y: i * base, width: cols, height: i === n - 1 ? usableRows - base * (n - 1) : base }));
}

const fit = (text: string, width: number): string => {
  const cut = [...text].slice(0, width).join("");
  return cut + " ".repeat(Math.max(0, width - [...cut].length));
};

/** A whole screen as text: a pane is a title row and its newest lines (or the lines `scroll` rows above them), cut to the pane's width. */
export function renderSplit(panes: PaneState[], focus: string, cols: number, rows: number, maximized?: string): string[] {
  const screen: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => " "));
  const put = (x: number, y: number, text: string) => {
    if (y < 0 || y >= rows) return;
    [...text].forEach((ch, i) => {
      if (x + i < cols) screen[y]![x + i] = ch;
    });
  };
  for (const box of layoutPanes(panes.map((p) => p.name), cols, rows, maximized)) {
    const pane = panes.find((p) => p.name === box.name)!;
    const focused = pane.name === focus;
    const status = pane.exited === undefined ? "" : ` (stopped${pane.exited ? `, exit ${pane.exited}` : ""})`;
    put(box.x, box.y, fit(`${focused ? "▶" : " "} ${pane.name}${status} ${"─".repeat(box.width)}`, box.width - (box.x + box.width < cols ? 1 : 0)));
    const bodyHeight = box.height - 1;
    const all = pane.buffer.all();
    const end = Math.max(0, all.length - pane.scroll);
    const visible = all.slice(Math.max(0, end - bodyHeight), end);
    visible.forEach((line, i) => put(box.x, box.y + 1 + i, fit(line, box.width - (box.x + box.width < cols ? 1 : 0))));
    if (box.x + box.width < cols) for (let y = box.y; y < box.y + box.height; y++) put(box.x + box.width - 1, y, "│");
  }
  put(0, rows - 1, fit("Tab: next pane   ↑/↓ PgUp/PgDn: scroll   f: full screen   q or Ctrl-C: stop", cols));
  return screen.map((row) => row.join(""));
}

/** The arguments of one browser's `extkit dev`: the command line without `--split`, the browser list and the port, with this browser and its own port. */
export function childArgs(rawArgs: string[], browser: string, port?: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg === "--split" || arg === "--all") continue;
    if (arg === "-b" || arg === "--browser" || arg === "-p" || arg === "--port") {
      i++;
      continue;
    }
    out.push(arg);
  }
  out.push("-b", browser);
  if (port !== undefined) out.push("--port", String(port));
  return out;
}

export type SplitKey = "next" | "prev" | "up" | "down" | "pageUp" | "pageDown" | "full" | "quit" | undefined;

/** What a keystroke from the terminal means. */
export function readKey(data: string): SplitKey {
  switch (data) {
    case "\t":
      return "next";
    case "\x1b[Z":
      return "prev";
    case "\x1b[A":
    case "k":
      return "up";
    case "\x1b[B":
    case "j":
      return "down";
    case "\x1b[5~":
      return "pageUp";
    case "\x1b[6~":
      return "pageDown";
    case "f":
      return "full";
    case "q":
    case "\x03":
      return "quit";
    default:
      return undefined;
  }
}

/** The state of the view and what keys do to it. Kept apart from the terminal so it can be tested. */
export class SplitController {
  focus: string;
  maximized: string | undefined;
  constructor(readonly panes: PaneState[], private readonly pageSize: () => number = () => 10) {
    this.focus = panes[0]?.name ?? "";
  }

  /** Returns true when the key means quit. */
  press(key: SplitKey): boolean {
    if (key === "quit") return true;
    const names = this.panes.map((p) => p.name);
    const index = names.indexOf(this.focus);
    const pane = this.panes[index];
    if (key === "next") this.focus = names[(index + 1) % names.length]!;
    else if (key === "prev") this.focus = names[(index - 1 + names.length) % names.length]!;
    else if (key === "full") this.maximized = this.maximized ? undefined : this.focus;
    else if (pane) {
      const max = Math.max(0, pane.buffer.all().length - 1);
      const step = key === "pageUp" || key === "pageDown" ? this.pageSize() : 1;
      if (key === "up" || key === "pageUp") pane.scroll = Math.min(max, pane.scroll + step);
      else if (key === "down" || key === "pageDown") pane.scroll = Math.max(0, pane.scroll - step);
    }
    if (this.maximized && key === "next") this.maximized = this.focus;
    if (this.maximized && key === "prev") this.maximized = this.focus;
    return false;
  }
}

export interface SplitIO {
  stdin: NodeJS.ReadStream & { setRawMode?: (mode: boolean) => unknown };
  stdout: NodeJS.WriteStream;
}

/**
 * Starts one `extkit dev` per browser and shows them in panes until the user quits. Resolves with the exit code.
 * The terminal is put back (screen, cursor, raw mode) on every way out.
 */
export async function runSplitView(
  rawArgs: string[],
  browsers: string[],
  options: { port?: number | undefined; cliPath: string; io?: SplitIO },
): Promise<number> {
  const io = options.io ?? { stdin: process.stdin as SplitIO["stdin"], stdout: process.stdout };
  const panes: PaneState[] = browsers.map((name) => ({ name, buffer: new PaneBuffer(), scroll: 0 }));
  const controller = new SplitController(panes, () => Math.max(1, (io.stdout.rows || 24) - 3));
  const children = browsers.map((name, i) =>
    Bun.spawn([process.execPath, options.cliPath, ...childArgs(rawArgs, name, options.port === undefined ? undefined : options.port + i)], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    }),
  );
  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  const draw = () => {
    drawTimer = undefined;
    const cols = io.stdout.columns || 80;
    const rows = io.stdout.rows || 24;
    io.stdout.write("\x1b[H" + renderSplit(panes, controller.focus, cols, rows, controller.maximized).join("\r\n"));
  };
  const redraw = () => {
    drawTimer ??= setTimeout(draw, 30);
  };
  const pump = async (stream: ReadableStream<Uint8Array>, pane: PaneState) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      pane.buffer.write(decoder.decode(chunk, { stream: true }));
      redraw();
    }
  };
  const pumps = children.flatMap((child, i) => [pump(child.stdout, panes[i]!), pump(child.stderr, panes[i]!)]);
  children.forEach((child, i) => void child.exited.then((code) => { panes[i]!.exited = code; redraw(); }));

  io.stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J");
  io.stdin.setRawMode?.(true);
  io.stdin.resume();
  let restore = () => {
    restore = () => {};
    io.stdin.setRawMode?.(false);
    io.stdin.pause();
    io.stdout.write("\x1b[?25h\x1b[?1049l");
  };
  const stopChildren = async () => {
    for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
    await Promise.race([Promise.allSettled(children.map((c) => c.exited)), new Promise((r) => setTimeout(r, 4000))]);
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
  };

  try {
    await new Promise<void>((resolve) => {
      const onData = (buf: Buffer) => {
        if (controller.press(readKey(buf.toString()))) resolve();
        else redraw();
      };
      io.stdin.on("data", onData);
      io.stdout.on("resize", redraw);
      draw();
      process.once("SIGTERM", resolve);
    });
  } finally {
    clearTimeout(drawTimer);
    await stopChildren();
    restore();
  }
  await Promise.allSettled(pumps);
  return 0;
}
