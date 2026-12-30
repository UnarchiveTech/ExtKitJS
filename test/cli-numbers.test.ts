import { expect, test } from "bun:test";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli.ts");

async function run(...args: string[]) {
  const proc = Bun.spawn(["bun", cli, ...args], { stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { err, code };
}

test("numeric flags reject junk with a usage error", async () => {
  for (const [flag, value] of [["--runs", "abc"], ["--runs", "2.5"], ["--runs", "100000000000"], ["--limit", "x"], ["--port", "1.5"], ["--port", "99999"]] as const) {
    const res = await run("perf", flag, value);
    expect(res.code).toBe(2);
    expect(res.err).toContain(`Invalid ${flag}`.replace("Invalid --port", "Invalid port").replace("Invalid --port", "Invalid port"));
  }
}, 40_000);
