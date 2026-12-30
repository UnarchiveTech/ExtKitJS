import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseFlags } from "../src/cli/flags";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test("a URL given to navigate or open is not the project folder", () => {
  for (const command of ["navigate", "open"]) {
    const f = parseFlags(command, ["https://example.com/a"]);
    expect(f.targetDir).toBe(process.cwd());
    expect(f.positionals).toEqual(["https://example.com/a"]);
  }
});

test("navigate still accepts a project folder after the URL", () => {
  const f = parseFlags("navigate", ["https://example.com", "./app"]);
  expect(f.targetDir).toBe(resolve("./app"));
  expect(f.positionals).toEqual(["https://example.com"]);
});

test("eval keeps the whole expression and uses the folder only when it exists", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "extkit-flags-"));
  dirs.push(dir);
  expect(parseFlags("eval", ["document.title"]).targetDir).toBe(process.cwd());
  expect(parseFlags("eval", ["1", "+", "1"]).positionals).toEqual(["1", "+", "1"]);
  const withDir = parseFlags("eval", ["document.title", dir]);
  expect(withDir.targetDir).toBe(dir);
  expect(withDir.positionals).toEqual(["document.title"]);
});

test("storage arguments are not the project folder", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "extkit-flags-"));
  dirs.push(dir);
  const f = parseFlags("storage", ["set", "theme", "dark"]);
  expect(f.targetDir).toBe(process.cwd());
  expect(f.positionals).toEqual(["set", "theme", "dark"]);
  const g = parseFlags("storage", ["get", "theme", dir]);
  expect(g.targetDir).toBe(dir);
  expect(g.positionals).toEqual(["get", "theme"]);
});

test("telemetry subcommand is not the project folder", () => {
  const f = parseFlags("telemetry", ["enable"]);
  expect(f.targetDir).toBe(process.cwd());
  expect(f.positionals).toEqual(["enable"]);
  expect(parseFlags("telemetry", ["status", "./app"]).targetDir).toBe(resolve("./app"));
});

test("other commands still take the folder as their positional", () => {
  expect(parseFlags("build", ["./app"]).targetDir).toBe(resolve("./app"));
});

test("-b takes a comma list and keeps the first as the main browser", () => {
  const flags = parseFlags("dev", ["-b", "firefox,chrome,firefox"]);
  expect(flags.browser).toBe("firefox");
  expect(flags.browsersList).toEqual(["firefox", "chrome"]);
  expect(parseFlags("dev", ["-b", "chrome"]).browsersList).toEqual(["chrome"]);
  expect(parseFlags("dev", []).browsersList).toEqual([]);
});

test("dev picks the browsers from -b, --all and the project's targets", async () => {
  const { devBrowsers } = await import("../src/cli/commands/dev");
  const dir = await mkdtemp(resolve(tmpdir(), "extkit-devb-"));
  dirs.push(dir);
  expect(await devBrowsers(dir, ["chrome", "firefox"], false, "chrome")).toEqual(["chrome", "firefox"]);
  expect(await devBrowsers(dir, [], false, "edge")).toEqual(["edge"]);
  expect(await devBrowsers(dir, [], true, undefined)).toEqual(["chrome", "firefox"]);
  await Bun.write(
    resolve(dir, "extkit.config.ts"),
    `export default { targets: ["firefox-mv2", "chrome-mv3", "safari-mv3", "firefox-mv3"] };\n`,
  );
  expect(await devBrowsers(dir, [], true, undefined)).toEqual(["firefox", "chrome"]);
});
