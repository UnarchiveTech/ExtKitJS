/**
 * Removes the `//# sourceMappingURL=` and `//# debugId=` comments from the built JavaScript in `dist/`.
 *
 * The npm package leaves out `dist/**\/*.map` (4.6 MB of a 1.3 MB package), so a comment that points at a map would point at a
 * file that is not there, and every tool that reads the file and follows the comment (bundlers, profilers, DevTools) prints
 * "Could not decode sourcemap" for extkit's own files. Run by `prepack`, so a local `bun run build:cli` keeps its maps.
 *
 *   bun scripts/strip-sourcemap-refs.ts [dir]
 */
import { join } from "node:path";

/** The code without its trailing source map comments. */
export function stripSourceMapRefs(code: string): string {
  return code.replace(/^\/\/# (?:sourceMappingURL|debugId)=.*(?:\r?\n|$)/gm, "");
}

if (import.meta.main) {
  const dir = join(import.meta.dir, "..", Bun.argv[2] ?? "dist");
  let changed = 0;
  for (const rel of new Bun.Glob("**/*.js").scanSync({ cwd: dir })) {
    const path = join(dir, rel);
    const code = await Bun.file(path).text();
    const stripped = stripSourceMapRefs(code);
    if (stripped !== code) {
      await Bun.write(path, stripped);
      changed++;
    }
  }
  console.log(`stripped source map comments from ${changed} files in ${dir}`);
}
