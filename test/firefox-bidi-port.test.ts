// Firefox picks its own debugging port (so parallel launches cannot meet on one): extkit reads it from the profile.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFirefoxBidiPort } from "../src/browsers/browser";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const make = async () => {
  const d = await mkdtemp(join(tmpdir(), "extkit-bidiport-"));
  dirs.push(d);
  return d;
};

test("the port is read once Firefox has written the file, even half written first", async () => {
  const dir = await make();
  setTimeout(() => void Bun.write(join(dir, "WebDriverBiDiServer.json"), '{"ws_ho'), 60);
  setTimeout(() => void Bun.write(join(dir, "WebDriverBiDiServer.json"), '{"ws_host":"127.0.0.1","ws_port":51209}'), 200);
  expect(await readFirefoxBidiPort(dir, () => true, 3000)).toBe(51209);
});

test("it gives up with 0 when the browser quit, or the file never comes", async () => {
  const dir = await make();
  expect(await readFirefoxBidiPort(dir, () => false, 3000)).toBe(0);
  expect(await readFirefoxBidiPort(dir, () => true, 150)).toBe(0);
  await Bun.write(join(dir, "WebDriverBiDiServer.json"), '{"ws_port":"x"}');
  expect(await readFirefoxBidiPort(dir, () => true, 150)).toBe(0);
});

test("the port Firefox says on its output counts when the file is not there yet", async () => {
  const dir = await make();
  const text = "*** headless\nWebDriver BiDi listening on ws://127.0.0.1:63958\n";
  expect(await readFirefoxBidiPort(dir, () => true, 1000, () => text)).toBe(63958);
});
