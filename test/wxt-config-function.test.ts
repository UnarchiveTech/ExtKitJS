import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWxtConfigFallback } from "../src/migrate/wxt-migrate";

test("a wxt.config that exports a function is called, so its manifest and srcDir are kept", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-wxtfn-"));
  try {
    await Bun.write(
      join(dir, "wxt.config.mjs"),
      `export default async () => ({ srcDir: "app", manifest: { name: "FromFunction" } });\n`,
    );
    const config = await readWxtConfigFallback(dir);
    expect(config?.srcDir).toBe("app");
    expect((config?.manifest as { name?: string } | undefined)?.name).toBe("FromFunction");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("wxt.config options that have no equivalent are listed, not dropped silently", async () => {
  const { droppedWxtOptions } = await import("../src/migrate/wxt-migrate");
  const warnings = droppedWxtOptions({ srcDir: "src", outDir: "x", zip: {}, hooks: {}, manifest: {} }, "wxt.config.ts");
  expect(warnings.length).toBe(3);
  expect(warnings.join("\n")).toContain('"outDir"');
  expect(warnings.join("\n")).toContain('"hooks"');
  expect(warnings.join("\n")).not.toContain('"srcDir"');
});

test("a console.log in wxt.config does not reach stdout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-wxtlog-"));
  const logged: string[] = [];
  const realLog = console.log;
  const realErr = console.error;
  const errs: string[] = [];
  try {
    await Bun.write(join(dir, "wxt.config.mjs"), `console.log("hello from config");\nexport default { srcDir: "src" };\n`);
    console.log = (...a: unknown[]) => void logged.push(a.join(" "));
    console.error = (...a: unknown[]) => void errs.push(a.join(" "));
    await readWxtConfigFallback(dir);
  } finally {
    console.log = realLog;
    console.error = realErr;
    await rm(dir, { recursive: true, force: true });
  }
  expect(logged).toEqual([]);
  expect(errs.join("\n")).toContain("hello from config");
});
