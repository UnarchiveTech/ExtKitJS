import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { analyzeContentSize, outputsFromMetafile, packageBytes, packageOf } from "../src/build/size";

const TMP = join(import.meta.dir, ".tmp-build-size");
afterAll(() => rm(TMP, { recursive: true, force: true }));

describe("helpers", () => {
  test("packageOf finds the nearest package, scoped or not", () => {
    expect(packageOf("node_modules/lodash/fp.js")).toBe("lodash");
    expect(packageOf("/p/node_modules/@a/b/src/x.js")).toBe("@a/b");
    expect(packageOf("/p/node_modules/a/node_modules/b/x.js")).toBe("b");
    expect(packageOf("src/own.ts")).toBeUndefined();
  });

  test("outputsFromMetafile keeps scripts, sums per package, tolerates nothing", () => {
    expect(outputsFromMetafile(undefined)).toEqual([]);
    const outs = outputsFromMetafile({ outputs: { "dist/c/x.js": { bytes: 9, inputs: { "node_modules/p/a.js": { bytesInOutput: 4 }, "node_modules/p/b.js": { bytesInOutput: 3 }, "src/own.ts": { bytesInOutput: 2 } } }, "dist/c/x.css": { bytes: 1 } } });
    expect(outs).toHaveLength(1);
    expect(packageBytes(outs[0]!)).toEqual([{ name: "p", bytes: 7 }]);
    expect(outs[0]!.file).toBe("x.js");
  });
});

describe("analyzeContentSize", () => {
  const out = (file: string, bytes: number, inputs: Record<string, number>) => ({ file, bytes, inputs });
  const run = async (matches: string[], bytes: number, inputs: Record<string, number>, kb?: number) => {
    const dir = await mkdtemp(join(tmpdir(), "extkit-size-"));
    try {
      await mkdir(join(dir, "content-scripts"), { recursive: true });
      await Bun.write(join(dir, "content-scripts", "c.js"), "x".repeat(bytes));
      return analyzeContentSize({
        outDir: dir,
        manifest: { content_scripts: [{ matches, js: ["content-scripts/c.js"] }] },
        outputs: [out("c.js", bytes, inputs)],
        ...(kb ? { options: { contentScriptKb: kb } } : {}),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  test("a small script has no findings", async () => {
    expect(await run(["https://a.com/*"], 5_000, { "src/c.ts": 5_000 })).toEqual([]);
  });

  test("a large one names its biggest packages and how many pages run it", async () => {
    const [f, ...rest] = await run(["<all_urls>"], 300_000, { "node_modules/big/i.js": 200_000, "node_modules/mid/i.js": 60_000, "src/c.ts": 40_000 });
    expect(rest).toEqual([]);
    expect(f!.code).toBe("LARGE_CONTENT_SCRIPT");
    expect(f!.message).toContain("every page the user opens");
    expect(f!.message).toContain("big (195 KB), mid (59 KB)");
    const specific = await run(["https://a.com/*"], 300_000, { "src/c.ts": 300_000 });
    expect(specific[0]!.message).toContain("matching https://a.com/*");
  });

  test("the limit can be raised or lowered", async () => {
    expect(await run(["https://a.com/*"], 150_000, {}, 200)).toEqual([]);
    expect((await run(["https://a.com/*"], 60_000, {}, 50)).map((f) => f.code)).toEqual(["LARGE_CONTENT_SCRIPT"]);
  });

  test("a known heavy package gets a lighter option; a small one does not", async () => {
    expect((await run(["https://a.com/*"], 40_000, { "node_modules/moment/m.js": 30_000 })).map((f) => f.message)[0]).toContain("dayjs");
    expect(await run(["https://a.com/*"], 5_000, { "node_modules/moment/m.js": 2_000 })).toEqual([]);
  });

  test("one package bundled from two places is a duplicate, and says what it costs", async () => {
    const f = await run(["https://a.com/*"], 50_000, { "/p/node_modules/dup/i.js": 20_000, "/p/node_modules/a/node_modules/dup/i.js": 18_000 });
    expect(f).toHaveLength(1);
    expect(f[0]!.code).toBe("DUPLICATE_DEPENDENCY");
    expect(f[0]!.message).toContain("dup is bundled 2 times");
    expect(f[0]!.message).toContain("18 KB");
  });
});

describe("in a real build", () => {
  async function project(files: Record<string, string>, config = "") {
    const dir = await mkdtemp(join(TMP.replace(/\.tmp-build-size$/, ""), ".tmp-bs-"));
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`);
    for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
    return dir;
  }
  const quiet = async <T,>(fn: () => Promise<T>) => {
    const real = console.warn;
    console.warn = () => {};
    try { return await fn(); } finally { console.warn = real; }
  };
  const big = `export const big = ${JSON.stringify("y".repeat(150_000))};\n`;

  test("a heavy package in a content script is reported with its size and where it runs", async () => {
    const dir = await project({
      "node_modules/bigpkg/index.js": big,
      "entrypoints/content.ts": `import { big } from "bigpkg";\nexport default defineContentScript({ matches: ["<all_urls>"], main() { console.log(big.length); } });\n`,
    });
    try {
      const { findings } = await quiet(() => buildExtension(dir, { browser: "chrome" }));
      const f = findings!.find((x) => x.code === "LARGE_CONTENT_SCRIPT")!;
      expect(f.message).toContain("bigpkg");
      expect(f.message).toContain("every page the user opens");
      expect(f.fix).toContain("import()");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("checks.contentScriptKb raises the limit, and checks.ignore silences the code", async () => {
    const files = {
      "node_modules/bigpkg/index.js": big,
      "entrypoints/content.ts": `import { big } from "bigpkg";\nexport default defineContentScript({ matches: ["https://a.com/*"], main() { console.log(big.length); } });\n`,
    };
    const raised = await project(files, `checks: { contentScriptKb: 500 }`);
    const ignored = await project(files, `checks: { ignore: ["LARGE_CONTENT_SCRIPT"] }`);
    try {
      expect((await quiet(() => buildExtension(raised, { browser: "chrome" }))).findings!.some((x) => x.code === "LARGE_CONTENT_SCRIPT")).toBe(false);
      expect((await quiet(() => buildExtension(ignored, { browser: "chrome" }))).findings!.some((x) => x.code === "LARGE_CONTENT_SCRIPT")).toBe(false);
    } finally {
      await rm(raised, { recursive: true, force: true });
      await rm(ignored, { recursive: true, force: true });
    }
  });

  test("two copies of a package in one content script are reported", async () => {
    const dir = await project({
      "node_modules/dup/index.js": `export const v = "one"; export const pad = ${JSON.stringify("a".repeat(2000))};\n`,
      "node_modules/other/index.js": `import { v } from "dup"; export const o = v + "o";\n`,
      "node_modules/other/node_modules/dup/index.js": `export const v = "two"; export const pad = ${JSON.stringify("b".repeat(2000))};\n`,
      "entrypoints/content.ts": `import { v, pad } from "dup";\nimport { o } from "other";\nexport default defineContentScript({ matches: ["https://a.com/*"], main() { console.log(v, pad, o); } });\n`,
    });
    try {
      const { findings } = await quiet(() => buildExtension(dir, { browser: "chrome" }));
      expect(findings!.some((x) => x.code === "DUPLICATE_DEPENDENCY" && x.message.includes("dup is bundled 2 times"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("background and page size", () => {
  const o = (id: string, bytes: number, extra: Partial<import("../src/build/size").OutputInputs> = {}) => ({ file: id.split("/").pop()!, id, bytes, inputs: {}, imports: [], ...extra });

  test("a background over the limit names its packages and why it matters; under it, nothing", async () => {
    const { analyzeBackgroundSize } = await import("../src/build/size");
    const big = [o("./background.js", 400_000, { inputs: { "node_modules/big/i.js": 300_000, "src/b.ts": 50_000 } })];
    const [f] = analyzeBackgroundSize({ outputs: big });
    expect(f!.code).toBe("LARGE_BACKGROUND");
    expect(f!.message).toContain("every time it wakes");
    expect(f!.message).toContain("big (293 KB)");
    expect(analyzeBackgroundSize({ outputs: [o("./background.js", 100_000)] })).toEqual([]);
    expect(analyzeBackgroundSize({ outputs: big, options: { backgroundKb: 500 } })).toEqual([]);
    expect(analyzeBackgroundSize({ outputs: [] })).toEqual([]);
  });

  test("a page counts its own chunk plus the shared ones it imports, once, and not another page's", async () => {
    const { analyzePageSize } = await import("../src/build/size");
    const outputs = [
      o("./a-chunk.js", 50_000, { entryPoint: "a.html", imports: ["./shared.js"] }),
      o("./b-chunk.js", 60_000, { entryPoint: "b.html", imports: ["./shared.js", "./shared.js"] }),
      o("./shared.js", 500_000, { inputs: { "node_modules/lib/i.js": 480_000 } }),
      o("./lazy.js", 900_000),
    ];
    const f = analyzePageSize({ outputs });
    expect(f.map((x) => x.file)).toEqual(["a.html", "b.html"]);
    expect(f[0]!.message).toContain("537 KB");
    expect(f[0]!.message).toContain("2 files");
    expect(f[1]!.message).toContain("547 KB");
    expect(f[0]!.message).toContain("lib (469 KB)");
    expect(analyzePageSize({ outputs, options: { pageKb: 600 } })).toEqual([]);
  });

  test("a dynamic import is not counted, because the page does not wait for it", async () => {
    const { outputsFromMetafile } = await import("../src/build/size");
    const [chunk] = outputsFromMetafile({ outputs: { "./c.js": { bytes: 9, entryPoint: "p.html", imports: [{ path: "./lazy.js", kind: "dynamic-import" }, { path: "./s.js", kind: "import-statement" }], inputs: {} } } });
    expect(chunk!.imports).toEqual(["./s.js"]);
  });

  async function project(files: Record<string, string>, config: string) {
    const dir = await mkdtemp(join(TMP.replace(/\.tmp-build-size$/, ""), ".tmp-bs-"));
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`);
    for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
    return dir;
  }
  const quiet = async <T,>(fn: () => Promise<T>) => {
    const real = console.warn;
    console.warn = () => {};
    try { return await fn(); } finally { console.warn = real; }
  };
  const big = `export const big = ${JSON.stringify("y".repeat(150_000))};\n`;

  test("in a real build, a heavy background and a heavy popup are both reported", async () => {
    const dir = await project(
      {
        "node_modules/bigpkg/index.js": big,
        "entrypoints/background.ts": `import { big } from "bigpkg";\nexport default () => console.log(big.length);\n`,
        "entrypoints/popup/index.html": `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
        "entrypoints/popup/main.ts": `import { big } from "bigpkg";\ndocument.body.textContent = String(big.length);\n`,
      },
      `checks: { backgroundKb: 100, pageKb: 100 }`,
    );
    try {
      const { findings } = await quiet(() => buildExtension(dir, { browser: "chrome" }));
      const codes = findings!.map((f) => f.code);
      expect(codes).toContain("LARGE_BACKGROUND");
      expect(codes).toContain("LARGE_PAGE");
      expect(findings!.find((f) => f.code === "LARGE_PAGE")!.message).toContain("bigpkg");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("with the default limits a small extension has no size findings", async () => {
    const dir = await project(
      {
        "entrypoints/background.ts": `export default () => {};\n`,
        "entrypoints/popup/index.html": `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
        "entrypoints/popup/main.ts": `document.body.textContent = "hi";\n`,
      },
      ``,
    );
    try {
      const { findings } = await quiet(() => buildExtension(dir, { browser: "chrome" }));
      expect(findings!.filter((f) => /LARGE_|DUPLICATE_|HEAVY_/.test(f.code))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("which file to put import() in", () => {
  const meta = {
    inputs: {
      "src/panel.ts": { imports: [{ path: "node_modules/chart.js/dist/chart.js", kind: "import-statement" }, { path: "src/util.ts", kind: "import-statement" }] },
      "src/lazy.ts": { imports: [{ path: "node_modules/zod/index.js", kind: "dynamic-import" }] },
      "node_modules/chart.js/dist/chart.js": { imports: [{ path: "node_modules/@kurkle/color/index.js", kind: "import-statement" }] },
    },
    outputs: {
      "dist/content.js": {
        bytes: 400_000,
        entryPoint: "src/panel.ts",
        inputs: { "node_modules/chart.js/dist/chart.js": { bytesInOutput: 300_000 }, "src/panel.ts": { bytesInOutput: 1000 } },
      },
    },
  };

  test("the metafile's import graph gives the own files that import a package statically", () => {
    const [o] = outputsFromMetafile(meta);
    expect(o!.importers).toEqual({ "chart.js": ["src/panel.ts"] });
  });

  test("the large content script finding names the importing file", () => {
    const outputs = outputsFromMetafile(meta);
    const findings = analyzeContentSize({
      outDir: "/nonexistent",
      manifest: { content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"] }] },
      outputs,
    });
    const large = findings.find((f) => f.code === "LARGE_CONTENT_SCRIPT");
    expect(large?.message).toContain("Imported statically by src/panel.ts (chart.js)");
    expect(large?.message).toContain("import()");
  });
});
