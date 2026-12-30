// The keys extkit.config.ts accepts. `satisfies Record<keyof ExtkitConfig, true>` makes the compiler fail when a key is added
// to or removed from ExtkitConfig without being added here, so the list used for "unknown key" warnings cannot go stale.
import type { ExtkitConfig } from "./types";

const KEYS = {
  srcDir: true, publicDir: true, entrypointsDir: true, filterEntrypoints: true, outDirTemplate: true, outDir: true,
  browser: true, targets: true, vendorVersion: true, manifestVersion: true, copyIgnore: true, compileIgnore: true,
  bundler: true, reactCompiler: true, crossOriginIsolated: true, minify: true, minifier: true, dropConsole: true,
  sourcemap: true, external: true, plugins: true, modules: true, hooks: true, alias: true, background: true,
  keepPreviousBuild: true, performance: true, checks: true, sourcePackages: true, apps: true, webExt: true, dev: true, imports: true,
  suppressWarnings: true, unlistedMatches: true, define: true, polyfill: true, folders: true, hashContentScripts: true,
  i18n: true, logLevel: true, logFormat: true, safari: true, companionExtensions: true, logger: true, debug: true, manifest: true,
} satisfies Record<keyof ExtkitConfig, true>;

export const CONFIG_KEYS: readonly string[] = Object.keys(KEYS);

/** The known key a misspelled one is nearest to (two letters off at most), or undefined. */
export function closestConfigKey(typed: string): string | undefined {
  const distance = (a: string, b: string): number => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1]!.toLowerCase() === b[j - 1]!.toLowerCase() ? 0 : 1));
        prev = tmp;
      }
    }
    return row[b.length]!;
  };
  let best: { key: string; d: number } | undefined;
  for (const key of CONFIG_KEYS) {
    const d = distance(typed, key);
    if (d <= 2 && (!best || d < best.d)) best = { key, d };
  }
  return best?.key;
}

/** One warning per key in `config` that extkit does not know. Keys starting with `$` or `_` (tooling, comments) are left alone. */
export function unknownConfigKeyWarnings(config: object, file: string): string[] {
  const out: string[] = [];
  for (const key of Object.keys(config)) {
    if (CONFIG_KEYS.includes(key) || key.startsWith("$") || key.startsWith("_")) continue;
    const near = closestConfigKey(key);
    out.push(`[extkit] Warning: ${file}: unknown option "${key}" is ignored.${near ? ` Did you mean "${near}"?` : ""}`);
  }
  return out;
}
