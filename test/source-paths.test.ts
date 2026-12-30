import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * Tests, benchmarks and scripts name extkit's own source files as strings, built from pieces:
 *
 *   join(import.meta.dir, "..", "src", "quality", "index.ts")
 *   read("src/mcp/server.ts")
 *
 * TypeScript cannot check those, so a file that moved or was renamed breaks them without any compile error (the
 * `src/` reorganization broke a dozen tests and, in CI only, three end-to-end tests this way). This test resolves each one.
 */
const ROOT = resolve(import.meta.dir, "..");
const SRC = join(ROOT, "src");

/** A file, or a module name that resolves to one (`src/runtime/runtime` is `runtime.ts`). */
function resolvesToFile(path: string): boolean {
  return [path, `${path}.ts`, `${path}.tsx`, `${path}.js`, `${path}.mjs`, join(path, "index.ts")].some((p) => existsSync(p) && statSync(p).isFile());
}

export interface BadPath {
  file: string;
  path: string;
  why: string;
}

/** Every `join(import.meta.dir, "..", "src", ...)` and `read("src/...")` in `text` that does not point at a real source file. */
export function findBadSourcePaths(text: string, file: string): BadPath[] {
  const bad: BadPath[] = [];
  const fromDir = dirname(file);

  for (const m of text.matchAll(/\bjoin\(\s*import\.meta\.dir\s*,([^)]*)\)/g)) {
    // Keep the string literals up to the first argument that is not one (a variable, a template): the rest is not known.
    const parts: string[] = [];
    for (const arg of m[1]!.split(",")) {
      const lit = /^\s*"([^"]*)"\s*$/.exec(arg);
      if (!lit) break;
      parts.push(lit[1]!);
    }
    if (parts.length === 0) continue;
    const path = resolve(fromDir, ...parts);
    if (path !== SRC && !path.startsWith(SRC + sep)) continue; // other folders (dist, fixtures, temp dirs) are not this test's business
    const rel = relative(ROOT, path).split(sep).join("/");
    if (existsSync(path) && statSync(path).isDirectory()) {
      if (DIRECTORY_MODULES.has(rel) && !existsSync(join(path, "index.ts"))) bad.push({ file, path: rel, why: "is a folder without index.ts" });
    } else if (!resolvesToFile(path)) {
      bad.push({ file, path: rel, why: "does not exist" });
    }
  }

  for (const m of text.matchAll(/\b(?:read|readFileSync|readText)\(\s*["'`](src\/[^"'`$]+)["'`]/g)) {
    const path = join(ROOT, m[1]!);
    if (!resolvesToFile(path)) bad.push({ file, path: m[1]!, why: "does not exist" });
  }
  return bad;
}

/** Folders that used to be one module file and are imported by path (no `index.ts`), which is what broke the e2e tests. */
const DIRECTORY_MODULES = new Set(["src/runtime"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "fixtures" || e.name.startsWith(".tmp") || e.name.startsWith("fixture") || e.name === "tmp") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

test("every source path that tests, benchmarks and scripts build from strings points at a real file", () => {
  const self = import.meta.path;
  const files = [...walk(join(ROOT, "test")), ...walk(join(ROOT, "bench")), ...walk(join(ROOT, "scripts"))].filter((f) => f !== self);
  const bad = files.flatMap((f) => findBadSourcePaths(readFileSync(f, "utf8"), f));
  expect(bad.map((b) => `${relative(ROOT, b.file)}: ${b.path} ${b.why}`)).toEqual([]);
});

test("the check itself: it flags a moved file, a missing file and a module folder, and accepts real paths", () => {
  const file = join(ROOT, "test", "x.test.ts");
  const bad = (text: string) => findBadSourcePaths(text, file).map((b) => b.path);

  // the old flat names that the reorganization moved
  expect(bad(`join(import.meta.dir, "..", "src", "audit.ts")`)).toEqual(["src/audit.ts"]);
  expect(bad(`join(import.meta.dir, "..", "src", "commands", "publish.ts")`)).toEqual(["src/commands/publish.ts"]);
  expect(bad(`read("src/mcp-server.ts")`)).toEqual(["src/mcp-server.ts"]);
  // a folder that is imported like a file but has no index.ts
  expect(bad(`join(import.meta.dir, "..", "src", "runtime")`)).toEqual(["src/runtime"]);

  // real files, the entry points, and paths this check does not own
  expect(bad(`join(import.meta.dir, "..", "src", "quality", "index.ts")`)).toEqual([]);
  expect(bad(`join(import.meta.dir, "..", "src", "cli.ts")`)).toEqual([]);
  expect(bad(`join(import.meta.dir, "..", "src", "runtime", "runtime")`)).toEqual([]);
  expect(bad(`read("src/mcp/server.ts")`)).toEqual([]);
  expect(bad(`join(import.meta.dir, "..", "dist", "cli.js")`)).toEqual([]);
  expect(bad(`join(import.meta.dir, "fixtures", name)`)).toEqual([]);
  expect(bad(`join(tmp, "src", "manifest.ts")`)).toEqual([]);
});
