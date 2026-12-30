import { describe, expect, test } from "bun:test";
import { join } from "node:path";

/**
 * The runtime exports of every entry point in package.json "exports". Adding a name is a minor change, removing or
 * renaming one is a breaking change: both must be made on purpose, so this test fails until the snapshot is updated
 * (`UPDATE_API=1 bun test test/public-api.test.ts`) and docs/docs/guide/stability.md is read again.
 */
const ENTRIES: Record<string, string> = {
  ".": "../src/index",
  "./client": "../src/client",
  "./frameworks": "../src/frameworks",
  "./react": "../src/react",
  "./storage": "../src/storage",
  "./analytics": "../src/analytics",
  "./testing": "../src/testing",
  "./playwright": "../src/playwright",
  "./puppeteer": "../src/puppeteer",
  "./selenium": "../src/selenium",
  "./webdriverio": "../src/webdriverio",
  "./safari": "../src/safari",
  "./modules": "../src/modules",
  "./modules/auto-icons": "../src/modules/auto-icons",
  "./modules/welcome": "../src/modules/welcome",
  "./modules/analytics": "../src/modules/analytics",
  "./modules/i18n": "../src/modules/i18n",
  "./svelte-test": "../src/svelte-test",
};

const SNAPSHOT = join(import.meta.dir, "public-api.snapshot.json");

// Read statically so entry points with optional peer dependencies (react, svelte) need not be installed.
const transpiler = new Bun.Transpiler({ loader: "ts" });

async function namesOf(path: string): Promise<string[]> {
  const file = join(import.meta.dir, `${path}.ts`);
  const code = await Bun.file(file).text();
  expect(code).not.toMatch(/^export \*/m);
  return [...transpiler.scan(code).exports].sort();
}

async function current(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [name, path] of Object.entries(ENTRIES)) out[name] = await namesOf(path);
  return out;
}

describe("public API", () => {
  test("every entry point in package.json is covered, and no more", async () => {
    const pkg = JSON.parse(await Bun.file(join(import.meta.dir, "..", "package.json")).text());
    const listed = Object.keys(pkg.exports).filter((k) => k !== "./test" && k !== "./package.json");
    expect(listed.sort()).toEqual(Object.keys(ENTRIES).sort());
    // "./test" is an alias of "./testing".
    expect(pkg.exports["./test"]).toEqual(pkg.exports["./testing"]);
  });

  test("the exported names match the snapshot", async () => {
    const now = await current();
    if (process.env.UPDATE_API === "1") {
      await Bun.write(SNAPSHOT, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    const before = JSON.parse(await Bun.file(SNAPSHOT).text()) as Record<string, string[]>;
    const diff: string[] = [];
    for (const name of new Set([...Object.keys(before), ...Object.keys(now)])) {
      const was = new Set(before[name] ?? []);
      const is = new Set(now[name] ?? []);
      for (const n of was) if (!is.has(n)) diff.push(`${name}: removed ${n} (breaking)`);
      for (const n of is) if (!was.has(n)) diff.push(`${name}: added ${n} (minor)`);
    }
    expect(diff).toEqual([]);
  });

});
