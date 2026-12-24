import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (p: string) => Bun.file(join(root, p)).text();
const pkg = JSON.parse(await read("package.json")) as { version: string; engines: { bun: string } };
// ">=1.5.0" -> "1.5"
const bunMinor = pkg.engines.bun.replace(/^>=/, "").split(".").slice(0, 2).join(".");

describe("version claims match package.json", () => {
  test("every place that names the Bun floor names the one in engines", async () => {
    for (const file of ["website/index.html", "docs/bunpress.config.ts", "docs/docs/public/llms.txt", "docs/docs/guide/installation.md"]) {
      const text = await read(file);
      // "Bun 1.5+" or "Bun 1.5.0+", never a different minor
      for (const m of text.matchAll(/\bBun (\d+\.\d+)(?:\.\d+)?\+/g)) {
        expect(`${file}: Bun ${m[1]}+`).toBe(`${file}: Bun ${bunMinor}+`);
      }
      expect(text).toContain(`Bun ${bunMinor}`);
    }
  });

  test("llms.txt names the version being released", async () => {
    expect((await read("docs/docs/public/llms.txt")).split("\n")[0]).toContain(`(v${pkg.version})`);
  });
});
