import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { buildExtension } from "../src";

const TMP = join(import.meta.dir, ".tmp-esm-shared");
let n = 0;

// A module big enough (over the 16 KB chunk threshold) for the bundler to put it in a shared chunk.
const MARK = "SHAREDMARK" + "q".repeat(30);
const BLOB = MARK + Array.from({ length: 24_000 }, (_, i) => String.fromCharCode(97 + ((i * 7 + (i >> 3)) % 26))).join("");

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const dir = join(TMP, `p${n++}`);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "shared", version: "1.0.0" }));
  await Bun.write(join(dir, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(join(dir, "shared.ts"), `export const BLOB = ${JSON.stringify(BLOB)};\n`);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await Bun.write(join(dir, rel), text);
  }
  return dir;
}

const POPUP = {
  "entrypoints/popup/index.html": `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
  "entrypoints/popup/main.ts": `import { BLOB } from "../../shared";\ndocument.body.textContent = BLOB.length + "p";\n`,
};
const content = (body = `console.log(BLOB.length + "c");`, extra = "") =>
  `import { BLOB } from "../shared";\n${extra}export default { matches: ["https://example.com/*"], format: "esm", main() { ${body} } };\n`;

async function jsFilesWith(outDir: string, needle: string): Promise<string[]> {
  const hits: string[] = [];
  for (const rel of new Bun.Glob("**/*.js").scanSync({ cwd: outDir })) {
    if ((await readFile(join(outDir, rel), "utf8")).includes(needle)) hits.push(rel.replaceAll("\\", "/"));
  }
  return hits;
}

describe("ESM content scripts share chunks with the pages", () => {
  test("the module a popup and a content script both import is in the output once", async () => {
    const dir = await project({ ...POPUP, "entrypoints/ui.content.ts": content() });
    const res = await buildExtension(dir);
    const hits = await jsFilesWith(res.outDir, MARK);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/^chunks\//);

    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    expect(manifest.content_scripts).toHaveLength(1);
    expect(manifest.content_scripts[0].js).toEqual(["content-scripts/ui.js"]);
    const loader = await readFile(join(res.outDir, "content-scripts", "ui.js"), "utf8");
    const entryRel = loader.match(/getURL\("([^"]+)"\)/)![1]!;
    expect(entryRel).toBe("ui.content.js");
    expect(existsSync(join(res.outDir, entryRel))).toBe(true);
    expect((await readFile(join(res.outDir, entryRel), "utf8")).length).toBeLessThan(BLOB.length / 2);
  });

  test("only what the content script reaches is web-accessible", async () => {
    const dir = await project({ ...POPUP, "entrypoints/ui.content.ts": content() });
    const res = await buildExtension(dir);
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    const resources: string[] = manifest.web_accessible_resources.flatMap((w: { resources: string[] }) => w.resources);
    const chunk = (await jsFilesWith(res.outDir, MARK))[0]!;
    expect(resources).toContain("ui.content.js");
    expect(resources).toContain(chunk);
    expect(resources.some((r) => r.endsWith(".html"))).toBe(false);
    expect(resources.some((r) => r.includes("popup"))).toBe(false);
    expect(manifest.web_accessible_resources[0].matches).toEqual(["https://example.com/*"]);
  });

  test("the extension still builds twice in a row, and the loader and entry are in the build's outputs", async () => {
    const dir = await project({ ...POPUP, "entrypoints/ui.content.ts": content() });
    const first = await buildExtension(dir);
    const second = await buildExtension(dir);
    for (const res of [first, second]) {
      const rels = res.outputs.map((p) => relative(res.outDir, p).replaceAll("\\", "/"));
      expect(rels).toContain("content-scripts/ui.js");
      expect(rels).toContain("ui.content.js");
      expect(rels).toContain("popup/index.html");
    }
  });

  test("two ESM content scripts and no page share a chunk too", async () => {
    const dir = await project({
      "entrypoints/a.content.ts": content(`console.log(BLOB.length, 1);`),
      "entrypoints/b.content.ts": content(`console.log(BLOB.length, 2);`),
    });
    const res = await buildExtension(dir);
    expect(await jsFilesWith(res.outDir, MARK)).toHaveLength(1);
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    expect(manifest.content_scripts.map((c: { js: string[] }) => c.js[0]).sort()).toEqual(["content-scripts/a.js", "content-scripts/b.js"]);
  });

  test("a CSS file the content script imports is listed in the manifest", async () => {
    const dir = await project({
      ...POPUP,
      "entrypoints/ui.css": ".x { color: red; }\n",
      "entrypoints/ui.content.ts": content(`console.log(1);`, `import "./ui.css";\n`),
    });
    const res = await buildExtension(dir);
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    expect(manifest.content_scripts[0].css).toEqual(["ui.content.css"]);
    expect(await readFile(join(res.outDir, "ui.content.css"), "utf8")).toContain("color");
  });

  test("an image the content script's code names is web-accessible; one only the popup uses is not", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const dir = await project({
      ...POPUP,
      "entrypoints/popup/main.ts": `import { BLOB } from "../../shared";\nimport pic from "./popup-only.png";\ndocument.body.textContent = BLOB.length + pic;\n`,
      "entrypoints/popup/popup-only.png": "",
      "entrypoints/logo.png": "",
      "entrypoints/ui.content.ts": `import logo from "./logo.png";\n` + content(`console.log(logo);`),
    });
    await Bun.write(join(dir, "entrypoints", "logo.png"), png);
    await Bun.write(join(dir, "entrypoints", "popup", "popup-only.png"), Uint8Array.from([...png, 9]));
    const res = await buildExtension(dir);
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    const resources: string[] = manifest.web_accessible_resources.flatMap((w: { resources: string[] }) => w.resources);
    expect(resources.some((r) => /logo/.test(r))).toBe(true);
    expect(resources.some((r) => /popup-only/.test(r))).toBe(false);
  });

  test("a public file the content script uses is web-accessible; one only the popup uses is not", async () => {
    const dir = await project({
      ...POPUP,
      "public/for-content.png": "c",
      "public/for-popup.png": "p",
      "entrypoints/popup/main.ts": `import { BLOB } from "../../shared";\nimport pic from "/for-popup.png";\ndocument.body.textContent = BLOB.length + pic;\n`,
      "entrypoints/ui.content.ts": `import pic from "/for-content.png";\n` + content(`console.log(pic);`),
    });
    const res = await buildExtension(dir);
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    const resources: string[] = manifest.web_accessible_resources.flatMap((w: { resources: string[] }) => w.resources);
    expect(resources).toContain("for-content.png");
    expect(resources).not.toContain("for-popup.png");
  });

  test("a script that reads import.meta.env.ENTRYPOINT is built on its own, as before", async () => {
    const dir = await project({
      ...POPUP,
      "entrypoints/ui.content.ts": content(`console.log(import.meta.env.ENTRYPOINT, BLOB.length);`),
    });
    const res = await buildExtension(dir);
    expect(existsSync(join(res.outDir, "content-scripts", "chunks", "ui.js"))).toBe(true);
    expect(await jsFilesWith(res.outDir, MARK)).toHaveLength(2);
  });

  test("a classic (default) content script is untouched by the shared build", async () => {
    const dir = await project({
      ...POPUP,
      "entrypoints/ui.content.ts": `import { BLOB } from "../shared";\nexport default { matches: ["https://example.com/*"], main() { console.log(BLOB.length); } };\n`,
    });
    const res = await buildExtension(dir);
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    expect(manifest.content_scripts[0].js).toEqual(["content-scripts/ui.js"]);
    expect((await readFile(join(res.outDir, "content-scripts", "ui.js"), "utf8"))).toContain(MARK);
    expect(manifest.web_accessible_resources).toBeUndefined();
  });

  test("MV2: the loader and its chunks are listed as web-accessible resources", async () => {
    const dir = await project({ ...POPUP, "entrypoints/ui.content.ts": content() });
    const res = await buildExtension(dir, { manifestVersion: 2 });
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    expect(manifest.web_accessible_resources).toContain("ui.content.js");
    expect(manifest.web_accessible_resources.some((r: string) => r.startsWith("chunks/"))).toBe(true);
  });
});

describe("edges", () => {
  test("a MAIN-world ESM script is still refused when a popup exists (it cannot find the extension)", async () => {
    const dir = await project({
      ...POPUP,
      "entrypoints/ui.content.ts": `export default { matches: ["https://example.com/*"], world: "MAIN", format: "esm", main() {} };\n`,
    });
    const err = await buildExtension(dir).then(() => "", (e: Error) => e.message);
    expect(err).toContain('cannot combine format: "esm" with world: "MAIN"');
  });

  test("an incremental build after a classic script became ESM does not reuse the old pages", async () => {
    const dir = await project({
      ...POPUP,
      "entrypoints/ui.content.ts": `import { BLOB } from "../shared";\nexport default { matches: ["https://example.com/*"], main() { console.log(BLOB.length); } };\n`,
    });
    const cache = {}; // as `extkit dev` keeps it: pass results are cached, entrypoints are read again
    await buildExtension(dir, { sessionCache: cache });
    const file = join(dir, "entrypoints", "ui.content.ts");
    await Bun.write(file, content());
    const res = await buildExtension(dir, { sessionCache: cache, changedFile: file });
    const manifest = JSON.parse(await readFile(res.manifestPath, "utf8"));
    expect(manifest.content_scripts[0].js).toEqual(["content-scripts/ui.js"]);
    expect(existsSync(join(res.outDir, "ui.content.js"))).toBe(true);
    expect(await jsFilesWith(res.outDir, MARK)).toHaveLength(1);
    expect(existsSync(join(res.outDir, "popup", "index.html"))).toBe(true);
  });

  test("finishSharedEsmContent names the script when its module was not emitted, and honours a flat output name", async () => {
    const { finishSharedEsmContent } = await import("../src/build/esm-content");
    const out = join(TMP, "unit-out");
    await mkdir(out, { recursive: true });
    const entry = { name: "ui", inputPath: join(TMP, "deep", "dir", "ui.content.ts") } as never;
    const config = { outDir: out } as never;
    const art = (rel: string, text: string) => ({ path: join(out, rel), text: async () => text }) as unknown as Bun.BuildArtifact;
    const base = { config, entries: [entry], root: TMP, usedPublicAssets: new Set<string>(), emitted: [] as string[] };

    const err = await finishSharedEsmContent({ ...base, outputs: [], keepDir: () => true }).then(() => "", (e: Error) => e.message);
    expect(err).toContain('Content script "ui"');
    expect(err).toContain("deep/dir/ui.content.js");

    const flat = await finishSharedEsmContent({ ...base, outputs: [art("ui.content.js", "export{}")], keepDir: () => false });
    expect(flat[0]!.assets).toEqual([join(out, "ui.content.js")]);
    expect(await Bun.file(join(out, "content-scripts", "ui.js")).text()).toContain('getURL("ui.content.js")');
  });
});
