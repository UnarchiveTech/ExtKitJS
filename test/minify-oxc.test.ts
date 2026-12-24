import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { buildExtension } from "../src/build";
import { isMinifiableJs, minifyJsWithOxc, OXC_MINIFY_MISSING } from "../src/build/minify-oxc";

const ROOT = join(import.meta.dir, ".tmp-minify-oxc");
const PROJECT = join(ROOT, "with-oxc");
// Outside this repo, whose own node_modules has oxc-minify and would be found by the upward lookup.
let BARE = "";

// A module and a classic script, each with if/return chains that Oxc folds and Bun does not.
const MODULE = `
export function grade(n) {
  if (n < 0) return "negative";
  if (n === 0) return "zero";
  if (n < 10) return "small";
  if (n < 100) return "medium";
  return "large";
}
export function sum(list) {
  let total = 0;
  for (const value of list) { if (value > 0) { total += value; } else { total -= 0; } }
  return total;
}
export const label = (flag) => { if (flag) { return "on"; } else { return "off"; } };
`;
const SCRIPT = `
// In a classic script a top-level function is a global that other scripts can read. Minified as a module it would be
// dropped as unused, so this line is what tells the two modes apart.
function keptGlobal() { return 7; }
(function () {
  var seen = [];
  function note(x) { if (x) { seen.push(x); return seen.length; } return 0; }
  globalThis.__oxcScript = { note: note, sloppy: function () { return typeof this; } };
})();
`;

beforeAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
  await mkdir(join(PROJECT, "node_modules"), { recursive: true });
  BARE = await mkdtemp(join(tmpdir(), "extkit-no-oxc-"));
  await Bun.write(join(PROJECT, "package.json"), JSON.stringify({ name: "with-oxc", version: "1.0.0" }));
  await Bun.write(join(BARE, "package.json"), JSON.stringify({ name: "without-oxc", version: "1.0.0" }));
  // The project's own copy of the package: a link to the one this repo has as a dev dependency. A "junction" works on Windows without extra rights and is a plain link elsewhere.
  await symlink(join(import.meta.dir, "..", "node_modules", "oxc-minify"), join(PROJECT, "node_modules", "oxc-minify"), "junction");
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
  if (BARE) await rm(BARE, { recursive: true, force: true });
});

describe("minifyJsWithOxc", () => {
  test("rewrites a module and a script smaller, and they still behave the same", async () => {
    const mod = join(PROJECT, "mod.js");
    const script = join(PROJECT, "script.js");
    await Bun.write(mod, MODULE);
    await Bun.write(script, SCRIPT);
    const result = await minifyJsWithOxc(PROJECT, [mod, script]);
    expect(result.files).toBe(2);
    expect(result.changed).toBe(2);
    expect(result.skipped).toEqual([]);
    expect(result.bytesAfter).toBeLessThan(result.bytesBefore);

    const after = await Bun.file(mod).text();
    expect(after.length).toBeLessThan(MODULE.length);
    // The module keeps its exports under the same names.
    const original = await import(`data:text/javascript;base64,${Buffer.from(MODULE).toString("base64")}`);
    const minified = await import(`data:text/javascript;base64,${Buffer.from(after).toString("base64")}`);
    expect(Object.keys(minified).sort()).toEqual(Object.keys(original).sort());
    for (const n of [-5, 0, 3, 42, 1000]) expect(minified.grade(n)).toBe(original.grade(n));
    expect(minified.sum([3, -1, 4, 0, 5])).toBe(original.sum([3, -1, 4, 0, 5]));
    expect(minified.label(true)).toBe("on");
    expect(minified.label(false)).toBe("off");

    // The script is still a script: no module syntax appeared, and it runs.
    const scriptAfter = await Bun.file(script).text();
    expect(scriptAfter).not.toMatch(/\bexport\b/);
    // Run it for real, in its own process, and compare with the original script.
    const probe = '\nconsole.log(JSON.stringify([globalThis.__oxcScript.note("a"), globalThis.__oxcScript.note(""), globalThis.__oxcScript.note("b"), typeof keptGlobal]));\n';
    const run = async (code: string, name: string): Promise<string> => {
      const file = join(PROJECT, name);
      await Bun.write(file, code + probe);
      const proc = Bun.spawn(["bun", file], { stdout: "pipe", stderr: "pipe" });
      const [out, , exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(exit).toBe(0);
      return out.trim();
    };
    expect(await run(scriptAfter, "run-min.js")).toBe('[1,0,2,"function"]');
    expect(await run(SCRIPT, "run-orig.js")).toBe('[1,0,2,"function"]');
  });

  test("leaves a file alone when the result would not be smaller", async () => {
    const tiny = join(PROJECT, "tiny.js");
    await Bun.write(tiny, "a=1");
    const result = await minifyJsWithOxc(PROJECT, [tiny]);
    expect(result.changed).toBe(0);
    expect(result.skipped).toEqual([{ file: tiny, reason: "not smaller" }]);
    expect(await Bun.file(tiny).text()).toBe("a=1");
    expect(result.bytesAfter).toBe(result.bytesBefore);
  });

  test("leaves a file that does not parse alone", async () => {
    const broken = join(PROJECT, "broken.js");
    await Bun.write(broken, "function (");
    const result = await minifyJsWithOxc(PROJECT, [broken]);
    expect(result.changed).toBe(0);
    expect(result.skipped).toEqual([{ file: broken, reason: "does not parse" }]);
    expect(await Bun.file(broken).text()).toBe("function (");
  });

  test("ignores files that are not JavaScript, and empty ones", async () => {
    const css = join(PROJECT, "a.css");
    const empty = join(PROJECT, "empty.js");
    await Bun.write(css, "a { color: red; }");
    await Bun.write(empty, "  \n");
    const result = await minifyJsWithOxc(PROJECT, [css, empty]);
    expect(result.files).toBe(1);
    expect(result.changed).toBe(0);
    expect(await Bun.file(css).text()).toBe("a { color: red; }");
    expect(isMinifiableJs("a.mjs")).toBe(true);
    expect(isMinifiableJs("a.js")).toBe(true);
    expect(isMinifiableJs("a.js.map")).toBe(false);
    expect(isMinifiableJs("a.css")).toBe(false);
    expect(isMinifiableJs("a.json")).toBe(false);
  });

  test("says how to install the package when the project does not have it", async () => {
    await expect(minifyJsWithOxc(BARE, [join(BARE, "x.js")])).rejects.toThrow(OXC_MINIFY_MISSING);
    expect(OXC_MINIFY_MISSING).toContain("bun add -d oxc-minify");
  });
});

describe('config "minifier"', () => {
  test('defaults to "bun" and accepts "oxc"', async () => {
    expect((await loadConfig(BARE)).minifier).toBe("bun");
    await Bun.write(join(BARE, "extkit.config.json"), JSON.stringify({ minifier: "oxc" }));
    expect((await loadConfig(BARE)).minifier).toBe("oxc");
  });

  test("rejects any other value and names the choices", async () => {
    await Bun.write(join(BARE, "extkit.config.json"), JSON.stringify({ minifier: "terser" }));
    await expect(loadConfig(BARE)).rejects.toThrow(/"minifier".*"terser".*"bun" or "oxc"/);
    await rm(join(BARE, "extkit.config.json"));
  });
});

describe('build with minifier "oxc"', () => {
  const background = Array.from({ length: 40 }, (_, i) => `export function f${i}(n) { if (n < ${i}) return "a${i}"; if (n === ${i}) return "b${i}"; return "c${i}"; }`).join("\n") +
    '\nconsole.log(f1(1), f2(2), f3(3), f4(4));\n';

  async function project(name: string, config: Record<string, unknown>): Promise<string> {
    const dir = join(ROOT, name);
    await mkdir(join(dir, "entrypoints"), { recursive: true });
    await mkdir(join(dir, "node_modules"), { recursive: true });
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    await Bun.write(join(dir, "entrypoints", "background.ts"), background);
    await Bun.write(join(dir, "extkit.config.json"), JSON.stringify({ manifest: { name }, checks: { level: "off" }, ...config }));
    await symlink(join(import.meta.dir, "..", "node_modules", "oxc-minify"), join(dir, "node_modules", "oxc-minify"), "junction");
    return dir;
  }

  test("the output is smaller than with Bun alone, and the step is timed", async () => {
    const plain = await buildExtension(await project("b-plain", {}), { browser: "chrome", mode: "production" });
    const oxc = await buildExtension(await project("b-oxc", { minifier: "oxc" }), { browser: "chrome", mode: "production" });
    const size = async (r: { outDir: string }) => (await Bun.file(join(r.outDir, "background.js")).text()).length;
    expect(await size(oxc)).toBeLessThan(await size(plain));
    expect(plain.stageTimings?.minifyMs).toBeUndefined();
    expect(typeof oxc.stageTimings?.minifyMs).toBe("number");
  });

  test("a build that writes source maps keeps Bun's output and says why", async () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
    try {
      const dir = await project("b-maps", { minifier: "oxc", sourcemap: "linked" });
      const r = await buildExtension(dir, { browser: "chrome", mode: "production" });
      expect(r.stageTimings?.minifyMs).toBeUndefined();
    } finally {
      console.warn = warn;
    }
    expect(warnings.some((w) => w.includes('minifier: "oxc" is skipped') && w.includes("sourcemap"))).toBe(true);
  });

  test("does nothing in a dev build, where nothing is minified", async () => {
    const dir = await project("b-dev", { minifier: "oxc" });
    const r = await buildExtension(dir, { browser: "chrome", mode: "development" });
    expect(r.stageTimings?.minifyMs).toBeUndefined();
  });
});
