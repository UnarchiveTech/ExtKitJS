// Detects imports whose casing differs from the file on disk (breaks on Linux). Split out of build.ts.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
export interface CaseMismatchFinding {
  file: string;
  specifier: string;
  actualPath: string;
}

export const CASE_EXTS = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".css", ".json", ".jsonc"];

/**
 * Checks relative imports in source files against exact on-disk directory entry casing
 * so Windows/macOS builds catch casing mismatches before Linux CI fails.
 */
export async function findCaseMismatchImports(
  files: string[],
): Promise<CaseMismatchFinding[]> {
  const findings: CaseMismatchFinding[] = [];
  const importRe = /(?:from|import)\s*["'](\.[^"'\n?#]+)["']/g;
  const dirCache = new Map<string, Map<string, string>>();

  const exactSegment = (dir: string, seg: string): string | undefined => {
    let map = dirCache.get(dir);
    if (!map) {
      map = new Map<string, string>();
      try {
        for (const entry of readdirSync(dir)) {
          map.set(entry.toLowerCase(), entry);
        }
      } catch {
        return undefined;
      }
      dirCache.set(dir, map);
    }
    return map.get(seg.toLowerCase());
  };

  for (const file of files) {
    if (!existsSync(file) || !/\.(ts|tsx|js|jsx|mts|mjs)$/.test(file)) continue;
    const text = await Bun.file(file).text();
    const baseDir = dirname(file);
    let m: RegExpExecArray | null;
    importRe.lastIndex = 0;
    while ((m = importRe.exec(text)) !== null) {
      const spec = m[1]!;
      const resolvedBase = resolve(baseDir, spec);
      const parent = dirname(resolvedBase);
      const targetBase = basename(resolvedBase);
      for (const ext of CASE_EXTS) {
        const expectedName = targetBase + ext;
        const actualName = exactSegment(parent, expectedName);
        if (!actualName) continue;
        if (actualName !== expectedName) {
          findings.push({
            file,
            specifier: spec,
            actualPath: join(parent, actualName),
          });
        }
        break;
      }
    }
  }
  return findings;
}
