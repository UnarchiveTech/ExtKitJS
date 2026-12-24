import { createRequire } from "node:module";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { findInstalledDir } from "../util/installed";

/**
 * An optional second minify pass. `Bun.build` minifies first; this runs Oxc's minifier over the finished JavaScript. Bun's
 * minifier leaves `if`/`return` chains as statements and reuses fewer names than Oxc does, so the same code comes out
 * about 3% smaller (5% gzipped) after this pass (see `bench/BENCHMARK.md`). It costs about 0.4 s for a 4.7 MB output.
 *
 * `oxc-minify` is not a dependency of extkit. It is resolved from the project, the same way `lightningcss` is, so a project
 * that does not ask for `minifier: "oxc"` never loads it.
 */

export interface OxcMinifyResult {
  /** JavaScript files looked at. */
  files: number;
  /** Files that were rewritten (smaller, and still parse). */
  changed: number;
  /** Files left as Bun wrote them, with the reason. */
  skipped: { file: string; reason: string }[];
  bytesBefore: number;
  bytesAfter: number;
  ms: number;
}

interface OxcMinifyModule {
  minifySync(
    filename: string,
    code: string,
    options?: Record<string, unknown>,
  ): { code: string; errors: readonly unknown[] };
}

export const OXC_MINIFY_MISSING =
  'minifier: "oxc" needs the oxc-minify package in your project. Install it with `bun add -d oxc-minify`, or remove the `minifier` option.';

function loadOxcMinify(rootDir: string): OxcMinifyModule {
  if (!findInstalledDir("oxc-minify", rootDir)) throw new Error(OXC_MINIFY_MISSING);
  const mod = createRequire(join(rootDir, "package.json"))("oxc-minify") as Partial<OxcMinifyModule>;
  if (typeof mod.minifySync !== "function") {
    throw new Error('minifier: "oxc" found oxc-minify, but it has no minifySync(). Update it with `bun add -d oxc-minify@latest`.');
  }
  return mod as OxcMinifyModule;
}

/** True for files this pass may rewrite. Source maps are not touched here, so `build.ts` skips the pass when they are on. */
export function isMinifiableJs(path: string): boolean {
  return /\.(?:js|mjs)$/.test(path);
}

/**
 * Minifies each file in place. A file stays as Bun wrote it when Oxc reports an error, when the result is not smaller,
 * or when the result does not parse again, so this pass can make a build smaller but not break it. Files are processed
 * one at a time: the minifier is synchronous, and a thread pool would not cut the time much for a few hundred KB each.
 */
export async function minifyJsWithOxc(rootDir: string, paths: string[]): Promise<OxcMinifyResult> {
  const started = performance.now();
  const oxc = loadOxcMinify(rootDir);
  const result: OxcMinifyResult = { files: 0, changed: 0, skipped: [], bytesBefore: 0, bytesAfter: 0, ms: 0 };
  for (const file of paths.filter(isMinifiableJs)) {
    const code = await Bun.file(file).text();
    const before = Buffer.byteLength(code);
    result.files++;
    result.bytesBefore += before;
    result.bytesAfter += before;
    if (code.trim() === "") continue;
    const skip = (reason: string) => result.skipped.push({ file, reason });
    // A module (import/export) and a classic script differ in strictness and in what top-level names mean, so each is
    // minified as what it is. A content script built as an IIFE stays a script.
    const parsed = parseSync(file, code, { sourceType: "unambiguous" });
    if (parsed.errors.length > 0) {
      skip("does not parse");
      continue;
    }
    const isModule = parsed.module.hasModuleSyntax;
    let out: { code: string; errors: readonly unknown[] };
    try {
      out = oxc.minifySync(file, code, {
        module: isModule,
        compress: {},
        mangle: { toplevel: false },
        codegen: { removeWhitespace: true },
        sourcemap: false,
      });
    } catch {
      skip("the minifier threw");
      continue;
    }
    if (out.errors.length > 0) {
      skip("the minifier reported an error");
      continue;
    }
    const after = Buffer.byteLength(out.code);
    if (after >= before) {
      skip("not smaller");
      continue;
    }
    if (parseSync(file, out.code, { sourceType: isModule ? "module" : "script" }).errors.length > 0) {
      skip("the result does not parse");
      continue;
    }
    await Bun.write(file, out.code);
    result.changed++;
    result.bytesAfter += after - before;
  }
  result.ms = Math.round((performance.now() - started) * 100) / 100;
  return result;
}
