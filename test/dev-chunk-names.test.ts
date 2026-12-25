import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";

test("a dev build names chunks uniquely when two modules share a file name", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-devchunks-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "d", version: "1.0.0" }));
    await Bun.write(join(dir, "src/locales/ar.json"), JSON.stringify({ a: "one" }));
    await Bun.write(join(dir, "src/locales/background/ar.json"), JSON.stringify({ a: "two" }));
    await Bun.write(join(dir, "src/a/index.ts"), `export const a = "A";\n`);
    await Bun.write(join(dir, "src/b/index.ts"), `export const b = "B";\n`);
    await Bun.write(join(dir, "entrypoints/popup/index.html"), `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`);
    await Bun.write(
      join(dir, "entrypoints/popup/main.ts"),
      `export async function load() { return [(await import("../../src/locales/ar.json")).default, (await import("../../src/locales/background/ar.json")).default, (await import("../../src/a/index")).a, (await import("../../src/b/index")).b]; }\n(globalThis as any).__load = load;\n`,
    );
    const built = await buildExtension(dir, { browser: "chrome", manifestVersion: 3, devReloadPort: 5173 } as never);
    const chunks = await readdir(join(built.outDir, "chunks"));
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(new Set(chunks).size).toBe(chunks.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
