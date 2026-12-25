// A dev rebuild that reuses cached passes must write exactly what a full build writes. Each case changes a small project
// the way a developer would (edit, add, rename, delete), rebuilds with the session cache and the list of changed files
// (as `extkit dev` does), and compares every output file with a build that has no cache.
import { afterEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { buildExtension, type BuildSessionCache } from "../src/build";

const BASE = { browser: "chrome", devReloadPort: 4999, deferChecks: true } as const;
const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function project(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "extkit-cache-eq-")));
  dirs.push(dir);
  const files: Record<string, string> = {
    "extkit.config.jsonc": JSON.stringify({ manifest: { name: "Cache Equivalence", version: "1.0.0", description: "d" } }),
    "package.json": JSON.stringify({ name: "cache-eq", version: "1.0.0" }),
    "entrypoints/background.ts": `import { greet } from "../src/lib/util";\nconsole.log(greet("background"));\n`,
    "entrypoints/popup/index.html": `<!doctype html><html><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n`,
    "entrypoints/popup/main.ts": `import { greet } from "../../src/lib/util";\nimport "../../src/components/panel";\ndocument.getElementById("app")!.textContent = greet("popup");\n`,
    "entrypoints/page.content.ts": `import { greet } from "../src/lib/util";\nexport default defineContentScript({ matches: ["https://example.com/*"], main() { console.log(greet("content")); } });\n`,
    "src/lib/util.ts": `export const greet = (n: string) => "hi " + n;\n`,
    "src/components/panel.ts": `import { greet } from "../lib/util";\nconsole.log(greet("panel"));\n`,
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

async function snapshot(outDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else out.set(relative(outDir, p).replaceAll("\\", "/"), String(Bun.hash(await readFile(p))));
    }
  };
  await walk(outDir);
  return out;
}

function differences(incremental: Map<string, string>, full: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [f, h] of full) {
    if (!incremental.has(f)) out.push(`missing ${f}`);
    else if (incremental.get(f) !== h) out.push(`differs ${f}`);
  }
  for (const f of incremental.keys()) if (!full.has(f)) out.push(`extra ${f}`);
  return out;
}

/** Builds, runs `change` (which returns the files it touched), rebuilds from the cache, rebuilds without it, compares. */
async function compare(change: (dir: string) => Promise<string[]>, reported?: (touched: string[]) => string[]) {
  const dir = await project();
  const cache: BuildSessionCache = {};
  await buildExtension(dir, { ...BASE, sessionCache: cache });
  const touched = await change(dir);
  const incremental = await buildExtension(dir, { ...BASE, sessionCache: cache, changedFiles: reported ? reported(touched) : touched });
  const inc = await snapshot(incremental.outDir);
  const full = await buildExtension(dir, { ...BASE });
  return { diffs: differences(inc, await snapshot(full.outDir)), reused: incremental.stageTimings?.skippedPasses ?? [] };
}

describe("a dev rebuild from the pass cache matches a full build", () => {
  test("editing a module shared by every pass", async () => {
    const r = await compare(async (d) => {
      await appendFile(join(d, "src/lib/util.ts"), `console.log("edited");\n`);
      return ["src/lib/util.ts"];
    });
    expect(r.diffs).toEqual([]);
  });

  test("editing one page's own file reuses the other passes and still matches", async () => {
    const r = await compare(async (d) => {
      await appendFile(join(d, "entrypoints/popup/main.ts"), `console.log("popup edit");\n`);
      return ["entrypoints/popup/main.ts"];
    });
    expect(r.diffs).toEqual([]);
    expect(r.reused.length).toBeGreaterThan(0); // the cache did something, so the comparison means something
  });

  test("a new file nobody imports", async () => {
    expect((await compare(async (d) => { await writeFile(join(d, "src/lib/unused.ts"), `console.log("unused");\n`); return ["src/lib/unused.ts"]; })).diffs).toEqual([]);
  });

  test("a new file imported by an existing one, with and without the new file in the list", async () => {
    const add = async (d: string) => {
      await writeFile(join(d, "src/lib/extra.ts"), `console.log("extra");\n`);
      await appendFile(join(d, "src/components/panel.ts"), `import "../lib/extra";\n`);
      return ["src/components/panel.ts", "src/lib/extra.ts"];
    };
    expect((await compare(add)).diffs).toEqual([]);
    expect((await compare(add, (t) => [t[0]!])).diffs).toEqual([]);
  });

  test("a file deleted together with the import of it", async () => {
    const dir = await project();
    await writeFile(join(dir, "src/lib/gone.ts"), `console.log("gone");\n`);
    await appendFile(join(dir, "src/components/panel.ts"), `import "../lib/gone";\n`);
    const cache: BuildSessionCache = {};
    await buildExtension(dir, { ...BASE, sessionCache: cache });
    const panel = await readFile(join(dir, "src/components/panel.ts"), "utf8");
    await writeFile(join(dir, "src/components/panel.ts"), panel.replace(`import "../lib/gone";\n`, ""));
    await rm(join(dir, "src/lib/gone.ts"));
    const inc = await snapshot((await buildExtension(dir, { ...BASE, sessionCache: cache, changedFiles: ["src/components/panel.ts", "src/lib/gone.ts"] })).outDir);
    expect(differences(inc, await snapshot((await buildExtension(dir, { ...BASE })).outDir))).toEqual([]);
  });

  test("a module renamed and its importers updated", async () => {
    const r = await compare(async (d) => {
      await rename(join(d, "src/lib/util.ts"), join(d, "src/lib/helpers.ts"));
      const touched = ["src/lib/util.ts", "src/lib/helpers.ts"];
      for (const f of ["entrypoints/background.ts", "entrypoints/popup/main.ts", "entrypoints/page.content.ts", "src/components/panel.ts"]) {
        const t = await readFile(join(d, f), "utf8");
        await writeFile(join(d, f), t.replace(/lib\/util"/g, 'lib/helpers"').replace(/\.\.\/lib\/util/g, "../lib/helpers"));
        touched.push(f);
      }
      return touched;
    });
    expect(r.diffs).toEqual([]);
  });

  test("a new content script entrypoint", async () => {
    const r = await compare(async (d) => {
      await writeFile(join(d, "entrypoints/extra.content.ts"), `export default defineContentScript({ matches: ["https://example.org/*"], main() { console.log("extra"); } });\n`);
      return ["entrypoints/extra.content.ts"];
    });
    expect(r.diffs).toEqual([]);
  });

  test("the config and package.json clear the cache", async () => {
    const config = await compare(async (d) => {
      const t = await readFile(join(d, "extkit.config.jsonc"), "utf8");
      await writeFile(join(d, "extkit.config.jsonc"), t.replace('"description":"d"', '"description":"changed"'));
      return ["extkit.config.jsonc"];
    });
    expect(config.diffs).toEqual([]);
    expect(config.reused).toEqual([]);
    const pkg = await compare(async (d) => {
      await writeFile(join(d, "package.json"), JSON.stringify({ name: "cache-eq", version: "9.9.9" }));
      return ["package.json"];
    });
    expect(pkg.diffs).toEqual([]);
    expect(pkg.reused).toEqual([]);
  });

  test("the comparison can fail: naming the wrong changed file leaves a stale output", async () => {
    const r = await compare(
      async (d) => {
        await appendFile(join(d, "src/lib/util.ts"), `console.log("edited but not reported");\n`);
        return ["src/lib/util.ts"];
      },
      () => ["README.md"],
    );
    expect(r.diffs.length).toBeGreaterThan(0);
  });
});
