import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSafariToolchain, runDoctor, type ToolRunResult } from "../src/quality/doctor";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

const fake =
  (map: Record<string, ToolRunResult>) =>
  (cmd: string[]): ToolRunResult =>
    map[cmd[0] === "xcrun" ? "converter" : "select"] ?? { ok: false, stdout: "" };

const byName = (checks: Array<{ name: string }>, name: string) => checks.find((c) => c.name === name) as never as {
  status: string;
  message: string;
  fix?: string;
};

test("safari toolchain: full Xcode selected and the converter found passes both checks", () => {
  const checks = checkSafariToolchain(
    fake({
      select: { ok: true, stdout: "/Applications/Xcode.app/Contents/Developer" },
      converter: { ok: true, stdout: "/Applications/Xcode.app/Contents/Developer/usr/bin/safari-web-extension-converter" },
    }),
  );
  expect(byName(checks, "safari-xcode").status).toBe("pass");
  expect(byName(checks, "safari-xcode").message).toContain("/Applications/Xcode.app");
  expect(byName(checks, "safari-converter").status).toBe("pass");
  expect(byName(checks, "safari-converter").fix).toBeUndefined();
});

test("safari toolchain: only the command line tools selected warns with the xcode-select fix", () => {
  const checks = checkSafariToolchain(
    fake({ select: { ok: true, stdout: "/Library/Developer/CommandLineTools" }, converter: { ok: false, stdout: "" } }),
  );
  const xcode = byName(checks, "safari-xcode");
  expect(xcode.status).toBe("warn");
  expect(xcode.message).toContain("command line tools");
  expect(xcode.fix).toContain("sudo xcode-select -s /Applications/Xcode.app/Contents/Developer");
  const conv = byName(checks, "safari-converter");
  expect(conv.status).toBe("warn");
  expect(conv.fix).toContain("xcode-select");
});

test("safari toolchain: no developer directory at all warns and says to install Xcode", () => {
  const checks = checkSafariToolchain(fake({}));
  expect(byName(checks, "safari-xcode").status).toBe("warn");
  expect(byName(checks, "safari-xcode").fix).toContain("Install Xcode");
  expect(byName(checks, "safari-converter").status).toBe("warn");
});

async function project(config: string) {
  const root = await mkdtemp(join(tmpdir(), "extkit-doctor-safari-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "extkit.config.ts"), `export default { ${config} manifest: { name: "D", version: "1.0.0" } };\n`);
  await Bun.write(join(root, "entrypoints", "background.ts"), "console.log(1);\n");
  return root;
}

const safariNames = (checks: Array<{ name: string }>) => checks.map((c) => c.name).filter((n) => n.startsWith("safari-"));

test.skipIf(process.platform !== "darwin")("doctor runs the Safari checks only for a Safari project, on macOS", async () => {
  expect(safariNames((await runDoctor(await project(""))).checks)).toEqual([]);
  expect(safariNames((await runDoctor(await project(`browser: "safari",`))).checks)).toEqual(["safari-xcode", "safari-converter"]);
  expect(safariNames((await runDoctor(await project(`safari: { appName: "X" },`))).checks)).toEqual(["safari-xcode", "safari-converter"]);
  expect(safariNames((await runDoctor(await project(""), { browser: "safari" })).checks)).toEqual(["safari-xcode", "safari-converter"]);
});

test.skipIf(process.platform === "darwin")("doctor never runs the Safari checks off macOS", async () => {
  expect(safariNames((await runDoctor(await project(`browser: "safari",`))).checks)).toEqual([]);
});
