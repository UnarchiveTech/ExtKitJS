import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { packedLocalesPlugin } from "../src/frameworks";

/** The source of the decode module, read from the plugin the way the bundler does. */
function decoderSource(): string {
  let source = "";
  packedLocalesPlugin().setup({
    onResolve() {},
    onLoad(options: { namespace?: string }, cb: () => { contents: string }) {
      if (options.namespace === "extkit-packed-locale-decode") source = cb().contents;
    },
  } as never);
  return source;
}

async function decoder(dir: string): Promise<(b64: string) => unknown> {
  const file = join(dir, "decode.mjs");
  await Bun.write(file, decoderSource());
  return (await import(file)).decodePackedLocale;
}

test("the synchronous decoder gives back what deflate packed, for small, repetitive and large inputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-inflate-"));
  try {
    const decode = await decoder(dir);
    const samples: unknown[] = [
      { a: "x" },
      { greeting: "Héllo wörld ✓ 日本語", list: [1, 2, 3], nested: { k: "v".repeat(500) } },
      Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`key_${i}`, `Message number ${i % 17} with some shared words and {count, plural, one {# item} other {# items}}`])),
      Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, Array.from({ length: 30 }, () => Math.random().toString(36)).join("|")])),
    ];
    for (const sample of samples) {
      for (const level of [1, 6, 9] as const) {
        const packed = Buffer.from(Bun.deflateSync(new TextEncoder().encode(JSON.stringify(sample)), { level })).toString("base64");
        expect(decode(packed)).toEqual(sample);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a classic background that imports a packed locale stays classic, and named JSON imports work", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-packbg-"));
  try {
    const messages = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}`, `Message ${i} with enough text to be worth packing`]));
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
    await Bun.write(join(dir, "locales/de.json"), JSON.stringify({ ...messages, greeting: "Hallo", "not-a-name": "x" }));
    await Bun.write(
      join(dir, "extkit.config.ts"),
      `import { packedLocalesPlugin } from "${join(import.meta.dir, "..", "src", "frameworks").replaceAll("\\", "/")}";\nexport default { plugins: [packedLocalesPlugin({ rootDir: ${JSON.stringify(dir)} })] };\n`,
    );
    await Bun.write(
      join(dir, "entrypoints/background.ts"),
      `import de, { greeting } from "../locales/de.json";\nconsole.log(greeting, de.m5);\nexport default { main() {} };\n`,
    );
    const built = await buildExtension(dir, { browser: "chrome", manifestVersion: 3 });
    expect(built.background ?? "").not.toContain("module");
    const manifest = (await Bun.file(built.manifestPath).json()) as { background?: { type?: string } };
    expect(manifest.background?.type).toBeUndefined();
    const js = await Bun.file(join(built.outDir, "background.js")).text();
    expect(js).not.toContain("Message 5 with enough");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
