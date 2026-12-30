// `extkit dev --split`: one pane per browser. The drawing and the keys are plain functions; the process handling is run against a stand-in `extkit`.
import { afterAll, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PaneBuffer, SplitController, childArgs, layoutPanes, plainText, readKey, renderSplit, runSplitView, type PaneState } from "../src/cli/split-view";

const pane = (name: string, lines: string[] = []): PaneState => {
  const buffer = new PaneBuffer();
  buffer.write(lines.join("\n") + (lines.length ? "\n" : ""));
  return { name, buffer, scroll: 0 };
};

test("colour codes and control characters are dropped, a line that arrives in pieces is one line", () => {
  expect(plainText("\x1b[32mgreen\x1b[0m \x1b]0;title\x07ok\r")).toBe("green ok");
  const b = new PaneBuffer(3);
  b.write("hel");
  b.write("lo\nwor");
  expect(b.all()).toEqual(["hello", "wor"]);
  b.write("ld\r\na\nb\nc\n");
  expect(b.lines).toEqual(["a", "b", "c"]); // the oldest lines go when there are more than the limit
});

test("panes sit side by side on a wide screen and one above the other on a narrow one; one can have the whole screen", () => {
  expect(layoutPanes(["a", "b"], 100, 20)).toEqual([
    { name: "a", x: 0, y: 0, width: 50, height: 19 },
    { name: "b", x: 50, y: 0, width: 50, height: 19 },
  ]);
  expect(layoutPanes(["a", "b"], 60, 21)).toEqual([
    { name: "a", x: 0, y: 0, width: 60, height: 10 },
    { name: "b", x: 0, y: 10, width: 60, height: 10 },
  ]);
  expect(layoutPanes(["a", "b"], 100, 20, "b")).toEqual([{ name: "b", x: 0, y: 0, width: 100, height: 19 }]);
  expect(layoutPanes([], 100, 20)).toEqual([]);
});

test("the screen shows each pane's title, its newest lines cut to its width, the focus mark and the key help", () => {
  const a = pane("chrome", ["one", "two", "three"]);
  const b = pane("firefox", ["fx line that is much longer than the pane is wide ".repeat(3)]);
  b.exited = 1;
  const screen = renderSplit([a, b], "firefox", 80, 6);
  expect(screen).toHaveLength(6);
  expect(screen.every((row) => [...row].length === 80)).toBe(true);
  expect(screen[0]).toContain("  chrome ");
  expect(screen[0]).toContain("▶ firefox (stopped, exit 1)");
  expect(screen[1]!.slice(0, 40)).toContain("one");
  expect(screen[1]!.slice(40)).toContain("fx line");
  expect(screen[5]).toContain("Tab: next pane");
  // Only the newest lines fit: the 6-row screen has 4 rows of body for 3 lines; a 4-row screen has 2 rows of body, so the oldest line is not shown.
  expect(renderSplit([a], "chrome", 80, 4).join("\n")).not.toContain("one");
});

test("scrolling shows older lines", () => {
  const a = pane("chrome", ["l1", "l2", "l3", "l4", "l5"]);
  expect(renderSplit([a], "chrome", 40, 4).join("\n")).toContain("l5");
  a.scroll = 2;
  const text = renderSplit([a], "chrome", 40, 4).join("\n");
  expect(text).toContain("l3");
  expect(text).not.toContain("l5");
});

test("the command line of one browser's dev server has its own browser and port, and no --split or --all", () => {
  expect(childArgs(["dev", "proj", "-b", "chrome,firefox", "--split", "--open", "popup", "--port", "5000"], "firefox", 5001)).toEqual([
    "dev", "proj", "--open", "popup", "-b", "firefox", "--port", "5001",
  ]);
  expect(childArgs(["dev", "--all", "--split"], "chrome")).toEqual(["dev", "-b", "chrome"]);
});

test("keys: Tab and arrows, page keys, full screen, quit", () => {
  expect(["\t", "\x1b[Z", "\x1b[A", "j", "\x1b[5~", "\x1b[6~", "f", "q", "\x03", "x"].map(readKey)).toEqual([
    "next", "prev", "up", "down", "pageUp", "pageDown", "full", "quit", "quit", undefined,
  ]);
  const a = pane("chrome", Array.from({ length: 30 }, (_, i) => `l${i}`));
  const b = pane("firefox", ["x"]);
  const c = new SplitController([a, b], () => 10);
  expect(c.focus).toBe("chrome");
  c.press("next");
  expect(c.focus).toBe("firefox");
  c.press("next");
  expect(c.focus).toBe("chrome");
  c.press("prev");
  expect(c.focus).toBe("firefox");
  c.press("next");
  c.press("pageUp");
  expect(a.scroll).toBe(10);
  c.press("down");
  expect(a.scroll).toBe(9);
  for (let i = 0; i < 5; i++) c.press("pageUp");
  expect(a.scroll).toBe(29); // not past the oldest line
  c.press("full");
  expect(c.maximized).toBe("chrome");
  c.press("next");
  expect(c.maximized).toBe("firefox"); // full screen follows the focus
  c.press("full");
  expect(c.maximized).toBeUndefined();
  expect(c.press("quit")).toBe(true);
});

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test("runSplitView starts one process per browser, shows their output, and stops them all on q", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-split-"));
  dirs.push(dir);
  // A stand-in for the extkit CLI: says which browser it was started for, then stays alive until it is stopped.
  const fake = join(dir, "fake-cli.ts");
  await Bun.write(
    fake,
    `const b = process.argv[process.argv.indexOf("-b") + 1];
console.log("dev started for " + b, process.env.NO_COLOR);
await Bun.write(${JSON.stringify(join(dir, "alive-"))} + b, "1");
process.on("SIGTERM", async () => { await Bun.write(${JSON.stringify(join(dir, "stopped-"))} + b, "1"); process.exit(0); });
setInterval(() => {}, 1000);
`,
  );
  const stdin = Object.assign(new EventEmitter(), { setRawMode: (_: boolean) => stdin, resume: () => stdin, pause: () => stdin });
  const writes: string[] = [];
  const stdout = Object.assign(new EventEmitter(), { columns: 80, rows: 10, write: (s: string) => (writes.push(s), true) });
  const done = runSplitView(["dev", dir, "-b", "chrome,firefox", "--split"], ["chrome", "firefox"], {
    cliPath: fake,
    io: { stdin: stdin as never, stdout: stdout as never },
  });
  for (let i = 0; i < 100 && !(await Bun.file(join(dir, "alive-firefox")).exists() && await Bun.file(join(dir, "alive-chrome")).exists()); i++) await Bun.sleep(50);
  await Bun.sleep(200);
  const screen = writes.join("");
  expect(screen).toContain("\x1b[?1049h"); // its own screen
  expect(screen).toContain("dev started for chrome 1");
  expect(screen).toContain("dev started for firefox 1");
  stdin.emit("data", Buffer.from("\t"));
  stdin.emit("data", Buffer.from("q"));
  expect(await done).toBe(0);
  // Windows ends a process without telling it (no SIGTERM), so only elsewhere can the stand-in write its "stopped" file.
  if (process.platform !== "win32") {
    expect(await Bun.file(join(dir, "stopped-chrome")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "stopped-firefox")).exists()).toBe(true);
  }
  expect(writes.at(-1)).toContain("\x1b[?1049l"); // the terminal is put back
}, 20_000);
