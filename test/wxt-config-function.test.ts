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
