import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { installedVersion, resolveInstalled } from "../util/installed";
import { tailwindCandidates, type TailwindScanning } from "../util/tailwind-scan";
import { type BunPlugin, type OnLoadCallback, type PluginBuilder, type PluginConstraints } from "bun";
import { loadOptional, type DefaultExport } from "./shared";

type PostcssFactory = (plugins: unknown[]) => { process(css: string, options: { from: string }): Promise<{ css: string }> };
interface TailwindPostcssApi {
  default(): unknown;
}
/** Tailwind v3: a PostCSS plugin factory, plus the loader it uses for `tailwind.config.*` (TypeScript included). */
type TailwindV3Factory = (config: unknown) => unknown;
interface TailwindV3Content {
  files?: unknown[];
  [key: string]: unknown;
}
interface TailwindNodeApi {
  compile?(css: string, options: { base: string; onDependency(): void }): Promise<{ build?(candidates: string[]): string } | null>;
}
export function rebaseCssPackageUrls(css: string, cssFilePath: string, rootDir: string, rawCss?: string): string {
  const cssDir = dirname(cssFilePath);
  const importedPkgDirs: string[] = [];
  if (rawCss) {
    for (const m of rawCss.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) {
      const spec = m[1];
      if (!spec || spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("http")) continue;
      if (spec === "tailwindcss" || spec.startsWith("tailwindcss/")) continue;
      let resolved: string | undefined;
      try {
        resolved = Bun.resolveSync(spec, cssDir);
      } catch {
        let cur = resolve(rootDir);
        for (let i = 0; i < 4; i++) {
          const pkgJson = join(cur, "node_modules", spec, "package.json");
          if (existsSync(pkgJson)) {
            resolved = pkgJson;
            break;
          }
          const cand = join(cur, "node_modules", spec);
          if (existsSync(cand)) {
            resolved = cand;
            break;
          }
          const parent = dirname(cur);
          if (parent === cur) break;
          cur = parent;
        }
      }
      if (resolved) importedPkgDirs.push(dirname(resolved));
    }
  }
  return css.replace(/url\(\s*(['"]?)([^"')]+)\1\s*\)/g, (full, _q, rawRef: string) => {
    const cleanRef = rawRef.split(/[?#]/, 1)[0]!;
    if (
      !cleanRef ||
      cleanRef.startsWith("data:") ||
      cleanRef.startsWith("http:") ||
      cleanRef.startsWith("https:") ||
      cleanRef.startsWith("/")
    ) {
      return full;
    }
    const stripped = cleanRef.startsWith("./") ? cleanRef.slice(2) : cleanRef;
    if (stripped.startsWith("@") && !existsSync(join(cssDir, cleanRef))) {
      let resolved: string | undefined;
      try {
        resolved = Bun.resolveSync(stripped, rootDir);
      } catch {
        let cur = resolve(rootDir);
        for (let i = 0; i < 4; i++) {
          const cand = join(cur, "node_modules", stripped);
          if (existsSync(cand)) {
            resolved = cand;
            break;
          }
          const parent = dirname(cur);
          if (parent === cur) break;
          cur = parent;
        }
      }
      if (resolved) {
        const rel = relative(cssDir, resolved).replaceAll("\\", "/");
        const suffix = rawRef.slice(cleanRef.length);
        return `url(${JSON.stringify((rel.startsWith(".") ? rel : `./${rel}`) + suffix)})`;
      }
    }
    if (importedPkgDirs.length > 0 && !existsSync(join(cssDir, cleanRef))) {
      for (const pkgDir of importedPkgDirs) {
        const cand = join(pkgDir, cleanRef);
        if (existsSync(cand)) {
          const rel = relative(cssDir, cand).replaceAll("\\", "/");
          const suffix = rawRef.slice(cleanRef.length);
          return `url(${JSON.stringify((rel.startsWith(".") ? rel : `./${rel}`) + suffix)})`;
        }
      }
    }
    return full;
  });
}

function rewriteCssAliasImports(
  css: string,
  cssFilePath: string,
  alias: Record<string, string>,
  cacheDir: string,
): string | undefined {
  const aliasEntries = Object.entries(alias).sort((a, b) => b[0].length - a[0].length);
  if (aliasEntries.length === 0) return undefined;
  let changed = false;
  const origDir = dirname(cssFilePath);
  const rewritten = css.replace(
    /@import\s+(["'])([^"']+)\1/g,
    (full, q, spec: string) => {
      for (const [key, target] of aliasEntries) {
        if (spec === key || spec.startsWith(`${key}/`)) {
          const absTarget = spec === key ? target : join(target, spec.slice(key.length + 1));
          const rel = relative(cacheDir, absTarget).replaceAll("\\", "/");
          changed = true;
          return `@import ${q}${rel.startsWith(".") ? rel : `./${rel}`}${q}`;
        }
      }
      if (spec.startsWith(".")) {
        const absTarget = resolve(origDir, spec);
        const rel = relative(cacheDir, absTarget).replaceAll("\\", "/");
        return `@import ${q}${rel.startsWith(".") ? rel : `./${rel}`}${q}`;
      }
      return full;
    },
  );
  if (!changed) return undefined;
  return rewritten.replace(/@source\s+(["'])(\.[^"']+)\1/g, (_f, q, s: string) => {
    const absTarget = resolve(origDir, s);
    const rel = relative(cacheDir, absTarget).replaceAll("\\", "/");
    return `@source ${q}${rel.startsWith(".") ? rel : `./${rel}`}${q}`;
  });
}

/**
 * Loads `bun-plugin-tailwind` when installed in `rootDir` (rebasing monorepo CSS `url(@...)` assets
 * and resolving configured `@/`/`~/` `@import` aliases), or returns `undefined` if absent.
 */
export async function loadBunTailwindPlugin(
  rootDir: string,
  alias: Record<string, string> = {},
  scanning?: TailwindScanning,
): Promise<BunPlugin | undefined> {
  try {
    const resolved = resolveInstalled("bun-plugin-tailwind", rootDir);
    const mod = await import(resolved);
    const plugin = mod?.default ?? mod;
    if (plugin && typeof plugin.setup === "function") {
      const inner = plugin as BunPlugin;
      const onLoadCache = new Map<string, Promise<Awaited<ReturnType<OnLoadCallback>>>>();
      return {
        name: inner.name,
        setup(builder) {
          const proxiedBuilder = {
            ...builder,
            onResolve: builder.onResolve.bind(builder),
            onLoad(filter: PluginConstraints, cb: OnLoadCallback) {
              return builder.onLoad(filter, async (args) => {
                const key = `${args.namespace ?? "file"}::${args.path}`;
                let pending = onLoadCache.get(key);
                if (!pending) {
                  pending = (async () => {
                    let effectiveArgs = args;
                    let basePathForRebase = args.path;
                    let rawCssForRebase: string | undefined;
                    try {
                      const rawCss = await Bun.file(args.path).text();
                      rawCssForRebase = rawCss;
                      const cacheDir = join(rootDir, ".extkit", "css-alias");
                      const rewritten = rewriteCssAliasImports(rawCss, args.path, alias, cacheDir);
                      if (rewritten !== undefined) {
                        mkdirSync(cacheDir, { recursive: true });
                        const tempCssPath = join(cacheDir, `${Bun.hash(args.path).toString(36)}.css`);
                        writeFileSync(tempCssPath, rewritten);
                        effectiveArgs = { ...args, path: tempCssPath };
                        basePathForRebase = tempCssPath;
                      }
                    } catch { /* ignore */ }
                    const res = await cb(effectiveArgs);
                    const loaded = res as { contents?: unknown; loader?: string } | null | undefined;
                    if (loaded && typeof loaded.contents === "string" && (loaded.loader === "css" || !loaded.loader)) {
                      return {
                        ...loaded,
                        contents: rebaseCssPackageUrls(loaded.contents, basePathForRebase, rootDir, rawCssForRebase),
                      } as typeof res;
                    }
                    return res;
                  })();
                  onLoadCache.set(key, pending);
                }
                return pending;
              });
            },
          };
          return inner.setup(proxiedBuilder as PluginBuilder);
        },
      };
    }
  } catch {
    // bun-plugin-tailwind not installed; fall back to @tailwindcss/node + @tailwindcss/oxide if installed
  }
  return loadTailwindV4NodePlugin(rootDir, alias, scanning);
}

async function loadTailwindV4NodePlugin(
  rootDir: string,
  alias: Record<string, string> = {},
  scanning?: TailwindScanning,
): Promise<BunPlugin | undefined> {
  try {
    const nodeResolved = resolveInstalled("@tailwindcss/node", rootDir);
    const oxideResolved = resolveInstalled("@tailwindcss/oxide", rootDir);
    const twNode = await import(nodeResolved);
    const oxide = await import(oxideResolved);
    if (typeof twNode.compile !== "function" || typeof oxide.Scanner !== "function") {
      return undefined;
    }
    const candidatesByBase = new Map<string, string[]>();
    const compiledCache = new Map<string, Promise<{ contents: string; loader: "css" } | undefined>>();
    // Within one build every stylesheet that scans the same folder shares one result.
    const getCandidates = (scanBase: string) => {
      let cached = candidatesByBase.get(scanBase);
      if (!cached) {
        cached = tailwindCandidates(oxide, scanBase, scanning);
        candidatesByBase.set(scanBase, cached);
      }
      return cached;
    };
    return {
      name: "extkit-tailwind-v4-auto",
      setup(builder) {
        builder.onLoad({ filter: /\.css$/ }, (args) => {
          const key = args.path;
          let pending = compiledCache.get(key);
          if (!pending) {
            pending = (async () => {
              const rawCss = await Bun.file(args.path).text();
              if (
                !rawCss.includes("tailwindcss") &&
                !rawCss.includes("@tailwind") &&
                !rawCss.includes("@theme")
              ) {
                return undefined;
              }
              const srcMatch = rawCss.match(/@import\s+["']tailwindcss["']\s+source\(\s*["']([^"']+)["']\s*\)/);
              const scanBase = srcMatch?.[1] ? resolve(dirname(args.path), srcMatch[1]) : rootDir;
              const cacheDir = join(rootDir, ".extkit", "css-alias");
              const rewritten = rewriteCssAliasImports(rawCss, args.path, alias, cacheDir);
              const effectiveCss = rewritten ?? rawCss;
              const baseDir = rewritten ? cacheDir : dirname(args.path);
              const compiler = await twNode.compile(effectiveCss, {
                base: baseDir,
                onDependency() {},
              });
              const outCss = compiler.build(getCandidates(scanBase)) as string;
              return {
                contents: rebaseCssPackageUrls(outCss, args.path, rootDir, rawCss),
                loader: "css" as const,
              };
            })();
            compiledCache.set(key, pending);
          }
          return pending;
        });
      },
    };
  } catch {
    return undefined;
  }
}

/** The installed Tailwind's major version (looking from the stylesheet first, then the project), or undefined. */
export function tailwindMajor(rootDir: string, fromFile?: string): number | undefined {
  const version = (fromFile ? installedVersion("tailwindcss", dirname(fromFile)) : undefined) ?? installedVersion("tailwindcss", rootDir);
  const major = version ? Number.parseInt(version, 10) : Number.NaN;
  return Number.isNaN(major) ? undefined : major;
}

const TAILWIND_CONFIG_FILES = ["tailwind.config.ts", "tailwind.config.mts", "tailwind.config.cts", "tailwind.config.js", "tailwind.config.mjs", "tailwind.config.cjs"];

/** The nearest `tailwind.config.*` at or above `fromDir` (pages of a monorepo keep their own next to the page). */
export function findTailwindConfig(fromDir: string): string | undefined {
  let dir = resolve(fromDir);
  for (;;) {
    const found = TAILWIND_CONFIG_FILES.map((f) => join(dir, f)).find((f) => existsSync(f));
    if (found) return found;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Tailwind v3 resolves `content` globs against the working directory, but a config belongs to the folder it sits in.
 * Anchoring the globs there keeps one build correct for several configs without changing directory.
 */
function anchorTailwindContent(config: Record<string, unknown>, configDir: string): Record<string, unknown> {
  const anchor = (entry: unknown): unknown => {
    if (typeof entry !== "string") return entry;
    const negated = entry.startsWith("!");
    const glob = negated ? entry.slice(1) : entry;
    const abs = isAbsolute(glob) ? glob : join(configDir, glob).replaceAll("\\", "/");
    return negated ? `!${abs}` : abs;
  };
  const content = config["content"];
  if (Array.isArray(content)) return { ...config, content: content.map(anchor) };
  if (content && typeof content === "object" && Array.isArray((content as TailwindV3Content).files)) {
    const { files, ...rest } = content as TailwindV3Content;
    return { ...config, content: { ...rest, files: files!.map(anchor) } };
  }
  return config;
}

const TAILWIND_V3_DIRECTIVE = /@tailwind\s+(base|components|utilities|variants)\b/;

/**
 * Inlines `@import`s of stylesheets that hold Tailwind v3 directives. PostCSS builds a page's CSS as one unit, so the
 * page's own `tailwind.config.*` (and its `content` globs) decide which classes exist. Left as separate files, a
 * shared `global.css` would be compiled alone, against the shared package's config, and drop the page's classes.
 */
function inlineTailwindImports(css: string, file: string, depth = 0): string {
  if (depth > 5) return css;
  return css.replace(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?\s*;?/g, (whole, _quote: string, spec: string) => {
    if (/^(?:[a-z]+:)?\/\//i.test(spec)) return whole;
    let target: string;
    try {
      target = spec.startsWith(".") || isAbsolute(spec) ? resolve(dirname(file), spec) : resolveInstalled(spec, dirname(file));
    } catch {
      return whole;
    }
    if (!existsSync(target)) return whole;
    const nested = inlineTailwindImports(readFileSync(target, "utf8"), target, depth + 1);
    return TAILWIND_V3_DIRECTIVE.test(nested) ? nested : whole;
  });
}

/** A CommonJS function export seen through `import()`: the namespace's `default`, or the module itself. */
function callableExport<F extends (...args: never[]) => unknown>(mod: unknown): F | undefined {
  if (typeof mod === "function") return mod as F;
  const inner = (mod as DefaultExport | null | undefined)?.default;
  return typeof inner === "function" ? (inner as F) : undefined;
}

/** Compiles a stylesheet with Tailwind v3 (`@tailwind base|components|utilities`) the way its PostCSS plugin does. */
async function compileTailwindV3(css: string, file: string, rootDir: string): Promise<string | null> {
  const postcss = callableExport<PostcssFactory>(await loadOptional("postcss", rootDir, file));
  const factory = callableExport<TailwindV3Factory>(await loadOptional("tailwindcss", rootDir, file));
  if (!postcss || !factory) return null;
  const configFile = findTailwindConfig(dirname(file));
  let config: unknown = configFile;
  if (configFile) {
    const load = callableExport<(path: string) => Record<string, unknown>>(await loadOptional("tailwindcss/loadConfig", rootDir, file));
    // Older v3 releases have no loader; they read the file themselves and resolve content against the working directory.
    if (load) config = anchorTailwindContent(load(configFile), dirname(configFile));
  }
  const prefixerPlugin = callableExport<() => unknown>(await loadOptional("autoprefixer", rootDir, file));
  const plugins = [factory(config), ...(prefixerPlugin ? [prefixerPlugin()] : [])];
  return (await postcss(plugins).process(css, { from: file })).css;
}

/**
 * BunPlugin adapter for Tailwind CSS: v4 (`@tailwindcss/postcss` or `@tailwindcss/node`) and v3 (`tailwindcss` + `postcss`,
 * using the nearest `tailwind.config.*`).
 */
/**
 * Compiles a stylesheet with whichever Tailwind is installed, or returns null when it has nothing to compile (no Tailwind
 * directives, or no Tailwind installed). Used by the CSS plugin and by `?inline` CSS imports, which skip plugins.
 */
export async function compileTailwindStylesheet(
  css: string,
  file: string,
  rootDir: string,
  cssCache: Map<string, string> = new Map(),
): Promise<string | null> {
  // v3 scans the project's files for class names, so a stylesheet's output changes without the stylesheet changing:
  // it is compiled every time rather than cached by content.
  if (css.includes("@") && tailwindMajor(rootDir, file) === 3) {
    const source = TAILWIND_V3_DIRECTIVE.test(css) || !css.includes("@import") ? css : inlineTailwindImports(css, file);
    if (TAILWIND_V3_DIRECTIVE.test(source)) {
      const compiled = await compileTailwindV3(source, file, rootDir);
      if (compiled !== null) return compiled;
    }
  }
  if (!css.includes('@import "tailwindcss"') && !css.includes("@tailwind")) return null;
  const cacheKey = `${file}:${Bun.hash(css)}`;
  const cached = cssCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const postcss = callableExport<PostcssFactory>(await loadOptional("postcss", rootDir, file));
  const tw = await loadOptional<TailwindPostcssApi>("@tailwindcss/postcss", rootDir, file);
  if (postcss && tw) {
    const processed = await postcss([tw.default()]).process(css, { from: file });
    cssCache.set(cacheKey, processed.css);
    return processed.css;
  }
  const twNode = await loadOptional<TailwindNodeApi>("@tailwindcss/node", rootDir, file);
  if (twNode && typeof twNode.compile === "function") {
    const compiled = await twNode.compile(css, { base: dirname(file), onDependency: () => {} });
    if (compiled && typeof compiled.build === "function") {
      const outCss = compiled.build([]);
      cssCache.set(cacheKey, outCss);
      return outCss;
    }
  }
  return null;
}

export function tailwindPlugin(rootDir = process.cwd()): BunPlugin {
  const cssCache = new Map<string, string>();
  return {
    name: "extkit-tailwind",
    setup(builder) {
      builder.onLoad({ filter: /\.css$/ }, async (args) => {
        const css = await Bun.file(args.path).text();
        return { contents: (await compileTailwindStylesheet(css, args.path, rootDir, cssCache)) ?? css, loader: "css" };
      });
    },
  };
}
