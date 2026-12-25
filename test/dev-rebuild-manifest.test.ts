import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildExtension } from "../src";

test("a rebuild after one save keeps the manifest the first build wrote (content scripts stay in discovery order)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-rebuild-manifest-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "r", version: "1.0.0", description: "d" }));
    await Bun.write(join(dir, "entrypoints/background.ts"), "export default { main() {} };\n");
    // "z-main" runs in the page (its own pass); "a-iso", "b-iso" are isolated and are batched on a full build.
    await Bun.write(join(dir, "entrypoints/z-main.content.ts"), `export default { matches: ["https://a.test/*"], world: "MAIN", main() {} };\n`);
    await Bun.write(join(dir, "entrypoints/a-iso.content.ts"), `export default { matches: ["https://a.test/*"], main() { console.log("b"); } };\n`);
    await Bun.write(join(dir, "entrypoints/b-iso.content.ts"), `export default { matches: ["https://a.test/*"], main() { console.log("c"); } };\n`);
    const sessionCache = {};
    const options = { browser: "chrome", devReloadPort: 5173, sessionCache } as never;
    const first = await buildExtension(dir, options);
    // A Chromium dev build registers its content scripts at run time, so their order is in the list the dev client reads.
    const manifestOf = async (r: { manifestPath: string }) =>
      (await Bun.file(r.manifestPath).text()) + (await Bun.file(join(dirname(r.manifestPath), "extkit-content-scripts.json")).text());
    const before = await manifestOf(first);
    const listed = JSON.parse(await Bun.file(join(dirname(first.manifestPath), "extkit-content-scripts.json")).text()) as Array<{ js: string[] }>;
    expect(JSON.parse(before.slice(0, before.indexOf("\n}\n") + 2)).content_scripts).toBeUndefined();
    const names = listed.map((s) => s.js[0]);
    expect(names).toEqual(["content-scripts/a-iso.js", "content-scripts/b-iso.js", "content-scripts/z-main.js"]);

    await Bun.write(join(dir, "entrypoints/a-iso.content.ts"), `export default { matches: ["https://a.test/*"], main() { console.log("b2"); } };\n`);
    const second = await buildExtension(dir, { ...(options as object), changedFiles: [join(dir, "entrypoints/a-iso.content.ts")] } as never);
    expect(await manifestOf(second)).toBe(before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
