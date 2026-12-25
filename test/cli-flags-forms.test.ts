import { expect, test } from "bun:test";
import { normalizeFlagArgs, parseFlags } from "../src/cli/flags";

test("--name=value is read like --name value, but a path after = keeps its own =", () => {
  expect(normalizeFlagArgs(["--browser=firefox", "--mv=3", "x"]).args).toEqual(["--browser", "firefox", "--mv", "3", "x"]);
  expect(normalizeFlagArgs(["--chromium-binary=/a=b/chrome"]).args).toEqual(["--chromium-binary=/a=b/chrome"]);
  const flags = parseFlags("build", ["--browser=firefox", "--mv=2"]);
  expect(flags.browser).toBe("firefox");
  expect(flags.manifestVersion).toBe(2);
});

test("what follows -- is never read as a flag, and negative numbers are values", () => {
  const flags = parseFlags("eval", ["--", "-1", "--browser"]);
  expect(flags.positionals).toEqual(["-1", "--browser"]);
  expect(parseFlags("eval", ["-1"]).positionals).toEqual(["-1"]);
});

test("the smoke, perf and migrate flags are read", () => {
  const f = parseFlags("verify", ["--headed", "--runs", "5", "--why", "--url", "https://a.com/x", "--host-map", "a.com=127.0.0.1:4000", "--no-smoke", "--tests", "--wrap-vite-plugins", "--no-bun-check", "--keep-output-dir", "--native-host", "--fix", "--shrink", "--profile"]);
  expect(f.perfRuns).toBe(5);
  expect(f.why).toBe(true);
  expect(f.smokeUrls).toEqual(["https://a.com/x"]);
  expect(f.hostMap).toEqual({ "a.com": "127.0.0.1:4000" });
  expect(f.smokeFlag).toBe(false);
  expect(f.testsFlag).toBe(true);
  expect(f.bunCheck).toBe(false);
  expect(f.keepOutputDir).toBe(true);
});

test("a second project folder is an error, not a silent replacement", async () => {
  const proc = Bun.spawn(["bun", `${import.meta.dir}/../src/cli.ts`, "build", "a", "b"], { stdout: "pipe", stderr: "pipe" });
  const err = await new Response(proc.stderr).text();
  expect(await proc.exited).toBe(2);
  expect(err).toContain('Too many arguments for "build"');
}, 30_000);
