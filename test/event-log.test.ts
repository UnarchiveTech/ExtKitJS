// `.extkit/events.ndjson`: the dev session's events as lines an agent can tail.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDevServer } from "../src";
import { appendEvent, getEventLogPath, removeEventLog, resetEventLog } from "../src/dev/event-log";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), "extkit-events-"));
  dirs.push(d);
  return d;
};

test("the log has one JSON line per event, starts empty, is cut to its newest half when big, and can be removed", async () => {
  const dir = await temp();
  const path = getEventLogPath(dir, "chrome");
  expect(path).toBe(join(dir, ".extkit", "events-chrome.ndjson"));
  expect(getEventLogPath(dir)).toBe(join(dir, ".extkit", "events.ndjson"));
  expect(() => getEventLogPath(dir, "../x")).toThrow("Invalid browser name");
  await resetEventLog(path);
  await appendEvent(path, { kind: "build", n: 1 });
  await appendEvent(path, { kind: "reload", n: 2 });
  expect((await Bun.file(path).text()).trim().split("\n").map((l) => JSON.parse(l).n)).toEqual([1, 2]);
  await resetEventLog(path);
  expect(await Bun.file(path).text()).toBe("");
  const big = "x".repeat(60_000);
  for (let i = 0; i < 12; i++) await appendEvent(path, { n: i, big });
  const lines = (await Bun.file(path).text()).trim().split("\n");
  expect(lines.length).toBeLessThan(12);
  expect(JSON.parse(lines.at(-1)!).n).toBe(11); // the newest stay
  await removeEventLog(path);
  expect(await Bun.file(path).exists()).toBe(false);
  await removeEventLog(path); // already gone
});

test("extkit dev writes its builds and failed builds to the log", async () => {
  const dir = await temp();
  const w = (p: string, t: string) => Bun.write(join(dir, p), t);
  await w("package.json", `{"name":"x","version":"1.0.0"}`);
  await w("extkit.config.ts", `export default { manifest: { name: "X", version: "1.0.0", description: "d" } };\n`);
  await w("entrypoints/background.ts", `console.log(1);\n`);
  const dev = await startDevServer(dir);
  try {
    const path = getEventLogPath(dir, "chrome");
    const read = async () => (await Bun.file(path).text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect((await read()).some((e) => e.kind === "build" && typeof e.durationMs === "number")).toBe(true);
    await Bun.sleep(1000);
    await w("entrypoints/background.ts", `console.log(;\n`);
    for (let i = 0; i < 60 && !(await read()).some((e) => e.kind === "build-failed"); i++) await Bun.sleep(100);
    expect((await read()).some((e) => e.kind === "build-failed" && String(e.error).length > 0)).toBe(true);
  } finally {
    await dev.stop();
  }
}, 30_000);
