import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { installedVersion, isPackageInstalled, resolveInstalled } from "./util/installed";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { BunPlugin, OnLoadCallback, PluginBuilder, PluginConstraints } from "bun";

// Minimal shapes for the optional compilers this file drives. Each lists only what is called here; members that
// older releases lack are optional so the code keeps feature-detecting them.
interface VueStyleBlock {
  scoped?: boolean;
  module?: boolean | string;
  content: string;
}
interface VueSfcApi {
  parse(source: string, options: { filename: string }): {
    descriptor: {
      script?: unknown;
      scriptSetup?: unknown;
      template?: { content: string } | null;
      styles?: VueStyleBlock[];
    };
  };
  compileScript(descriptor: unknown, options: { id: string; inlineTemplate: boolean }): { content: string; bindings?: Record<string, unknown> };
  rewriteDefault?(source: string, as: string, plugins: string[]): string;
  compileTemplate(options: {
    source: string;
    filename: string;
    id: string;
    scoped: boolean;
    compilerOptions?: { bindingMetadata: Record<string, unknown> } | undefined;
  }): { code: string };
  compileStyle?(options: { source: string; filename: string; id: string; scoped: boolean; modules: boolean }): {
    code?: string;
    errors?: Array<{ message?: string } | undefined>;
    modules?: Record<string, string>;
  };
}
interface SvelteCompilerApi {
  VERSION?: string;
  preprocess?(
    source: string,
    preprocessor: {
      script(input: { content: string; attributes: Record<string, unknown> }): { code: string } | undefined;
    },
    options: { filename: string },
  ): Promise<{ code: string }>;
  compile(source: string, options: { filename: string; generate: string; css: string }): {
    js: { code: string };
    css?: { code: string } | null;
  };
  compileModule?(source: string, options: { filename: string; generate: string }): { js: { code: string } };
}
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
interface UnocssCoreApi {
  createGenerator(config: Record<string, unknown>): Promise<{ generate(code: string): Promise<{ css: string }> }>;
}
interface UnocssPresetApi extends DefaultExport {
  presetUno?: unknown;
}
interface BabelCoreApi {
  transformAsync(source: string, options: { filename: string; presets: unknown[] }): Promise<{ code?: string | null } | null>;
}
/** An ES module that may expose its value as `default` (CJS interop). */
interface DefaultExport {
  default?: unknown;
}

/**
 * Loads an optional package, looking in the project (`rootDir`) and, when given, next to the file being compiled: a
 * plugin created as `vuePlugin()` defaults `rootDir` to the working directory, which is not the project when the
 * CLI is pointed at another folder, while the file being compiled is always inside it.
 * Not installed means not available: probing must not make Bun auto-install it from the registry.
 */
async function loadOptional<T = DefaultExport>(id: string, rootDir = process.cwd(), fromFile?: string): Promise<T | null> {
  try {
    const base = [...(fromFile ? [dirname(fromFile)] : []), rootDir].find((dir) => isPackageInstalled(id, dir));
    if (!base) return null;
    const req = createRequire(join(base, "package.json"));
    const resolved = req.resolve(id);
    return (await import(resolved)) as T;
  } catch {
    try {
      return (await import(/* @vite-ignore */ id)) as T;
    } catch {
      return null;
    }
  }
}

/**
 * BunPlugin adapter for `.vue` Single File Components (requires `@vue/compiler-sfc` in project).
 */
export function vuePlugin(rootDir = process.cwd()): BunPlugin {
  const virtualCss = new Map<string, string>();
  return {
    name: "extkit-vue",
    setup(builder) {
      builder.onResolve({ filter: /\?vue-style\.css$/ }, (args) => ({
        path: args.path,
        namespace: "extkit-vue-css",
      }));

      builder.onLoad({ filter: /.*/, namespace: "extkit-vue-css" }, (args) => ({
        contents: virtualCss.get(args.path) ?? "",
        loader: "css",
      }));

      builder.onLoad({ filter: /\.vue$/ }, async (args) => {
        const sfc = await loadOptional<VueSfcApi>("@vue/compiler-sfc", rootDir, args.path);
        if (!sfc) {
          throw new Error("vuePlugin requires `@vue/compiler-sfc` to be installed.");
        }
        const source = await Bun.file(args.path).text();
        const { descriptor } = sfc.parse(source, { filename: args.path });
        const id = Bun.hash(args.path).toString(36);

        let code = "";
        let bindings: Record<string, unknown> | undefined;
        let templateInlined = false;
        if (descriptor.script || descriptor.scriptSetup) {
          const compiled = sfc.compileScript(descriptor, {
            id,
            inlineTemplate: Boolean(descriptor.scriptSetup && descriptor.template),
          });
          bindings = compiled.bindings;
          templateInlined = Boolean(descriptor.scriptSetup && descriptor.template);
          code += (typeof sfc.rewriteDefault === "function"
            ? sfc.rewriteDefault(compiled.content, "__sfc__", ["typescript"])
            : compiled.content.replace(/\bexport\s+default\b/, "const __sfc__ =")) + "\n";
        } else {
          code += "const __sfc__: any = {};\n";
        }

        if (descriptor.template && !templateInlined) {
          const tpl = sfc.compileTemplate({
            source: descriptor.template.content,
            filename: args.path,
            id,
            scoped: descriptor.styles?.some((s) => Boolean(s.scoped)) ?? false,
            compilerOptions: bindings ? { bindingMetadata: bindings } : undefined,
          });
          code += tpl.code + "\n__sfc__.render = render;\n";
        }

        if (descriptor.styles?.length) {
          const hasScoped = descriptor.styles.some((s) => Boolean(s.scoped));
          const cssModules: Record<string, Record<string, string>> = {};
          const compiledCss = descriptor.styles
            .map((s) => {
              if ((s.scoped || s.module) && typeof sfc.compileStyle === "function") {
                const res = sfc.compileStyle({
                  source: s.content,
                  filename: args.path,
                  id,
                  scoped: Boolean(s.scoped),
                  modules: Boolean(s.module),
                });
                if (res?.errors?.length) {
                  throw new Error(
                    `Vue style compile error in ${args.path}: ${res.errors.map((e) => e?.message ?? String(e)).join("; ")}`,
                  );
                }
                if (s.module && res?.modules) {
                  const modName = typeof s.module === "string" ? s.module : "$style";
                  cssModules[modName] = res.modules;
                }
                return res?.code ?? s.content;
              }
              return s.content;
            })
            .join("\n");
          if (hasScoped) {
            code += `\n__sfc__.__scopeId = ${JSON.stringify(`data-v-${id}`)};\n`;
          }
          if (Object.keys(cssModules).length > 0) {
            code += `\n__sfc__.__cssModules = ${JSON.stringify(cssModules)};\n`;
          }
          const cssId = `${args.path}?vue-style.css`;
          virtualCss.set(cssId, compiledCss);
          code += `\nimport ${JSON.stringify(cssId)};\n`;
        }

        code += "\nexport default __sfc__;\n";
        return { contents: code, loader: "ts" };
      });
    },
  };
}

/**
 * BunPlugin adapter for `.svelte` components (requires `svelte` in project).
 */
export function sveltePlugin(rootDir = process.cwd()): BunPlugin {
  const virtualCss = new Map<string, string>();
  const tsTranspiler = new Bun.Transpiler({ loader: "ts" });
  const cacheDir = join(rootDir, ".extkit", "cache", "svelte");
  let compilerPromise: Promise<SvelteCompilerApi | null> | undefined;
  const getCompiler = (fromFile?: string) =>
    (compilerPromise ??= loadOptional<SvelteCompilerApi>("svelte/compiler", rootDir, fromFile));

  return {
    name: "extkit-svelte",
    setup(builder) {
      builder.onResolve({ filter: /\?svelte-style\.css$/ }, (args) => ({
        path: args.path,
        namespace: "extkit-svelte-css",
      }));

      builder.onLoad({ filter: /.*/, namespace: "extkit-svelte-css" }, (args) => ({
        contents: virtualCss.get(args.path) ?? "",
        loader: "css",
      }));

      builder.onLoad({ filter: /\.svelte$/ }, async (args) => {
        const compiler = await getCompiler(args.path);
        if (!compiler) {
          throw new Error("sveltePlugin requires `svelte` to be installed.");
        }
        const rawSource = await Bun.file(args.path).text();
        const cacheRevision = `svelte-plugin-v2:${compiler.VERSION ?? "unknown"}:${Bun.version}`;
        const cacheKey = `${Bun.hash(args.path).toString(36)}-${Bun.hash(rawSource).toString(36)}-${Bun.hash(cacheRevision).toString(36)}`;
        const cacheFile = join(cacheDir, `${cacheKey}.json`);
        if (existsSync(cacheFile)) {
          try {
            const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as { js: string; css?: string };
            let jsOut = cached.js;
            if (cached.css) {
              const cssId = `${args.path}?svelte-style.css`;
              virtualCss.set(cssId, cached.css);
              jsOut = `import ${JSON.stringify(cssId)};\n${jsOut}`;
            }
            return { contents: jsOut, loader: "js" };
          } catch { /* ignore */ }
        }

        let source = rawSource;
        if (typeof compiler.preprocess === "function") {
          const pre = await compiler.preprocess(
            source,
            {
              script({ content, attributes }: { content: string; attributes: Record<string, unknown> }) {
                if (attributes?.lang === "ts") {
                  return { code: tsTranspiler.transformSync(content) };
                }
                return undefined;
              },
            },
            { filename: args.path },
          );
          source = pre.code;
        }
        const result = compiler.compile(source, {
          filename: args.path,
          generate: "client",
          css: "external",
        });
        let jsCode = result.js.code as string;
        const cssCode = result.css?.code as string | undefined;
        try {
          mkdirSync(cacheDir, { recursive: true });
          writeFileSync(cacheFile, JSON.stringify({ js: jsCode, css: cssCode }));
        } catch { /* ignore */ }
        if (cssCode) {
          const cssId = `${args.path}?svelte-style.css`;
          virtualCss.set(cssId, cssCode);
          jsCode = `import ${JSON.stringify(cssId)};\n${jsCode}`;
        }
        return { contents: jsCode, loader: "js" };
      });

      builder.onLoad({ filter: /\.svelte\.(ts|js|mts|mjs)$/ }, async (args) => {
        const compiler = await getCompiler(args.path);
        if (!compiler) {
          throw new Error("sveltePlugin requires `svelte` to be installed.");
        }
        let source = await Bun.file(args.path).text();
        if (args.path.endsWith(".ts") || args.path.endsWith(".mts")) {
          source = tsTranspiler.transformSync(source);
        }
        if (typeof compiler.compileModule === "function") {
          const result = compiler.compileModule(source, {
            filename: args.path,
            generate: "client",
          });
          return { contents: result.js.code, loader: "js" };
        }
        return { contents: source, loader: "js" };
      });
    },
  };
}

function rebaseCssPackageUrls(css: string, cssFilePath: string, rootDir: string): string {
  const cssDir = dirname(cssFilePath);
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
                    try {
                      const rawCss = await Bun.file(args.path).text();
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
                        contents: rebaseCssPackageUrls(loaded.contents, basePathForRebase, rootDir),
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
  return loadTailwindV4NodePlugin(rootDir, alias);
}

async function loadTailwindV4NodePlugin(
  rootDir: string,
  alias: Record<string, string> = {},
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
    const getCandidates = (scanBase: string) => {
      let cached = candidatesByBase.get(scanBase);
      if (!cached) {
        const scanner = new oxide.Scanner({
          sources: [
            { base: scanBase, pattern: "**/*", negated: false },
            { base: scanBase, pattern: "node_modules/**", negated: true },
            { base: scanBase, pattern: ".git/**", negated: true },
            { base: scanBase, pattern: "dist/**", negated: true },
            { base: scanBase, pattern: ".extension/**", negated: true },
            { base: scanBase, pattern: ".output/**", negated: true },
            { base: scanBase, pattern: ".wxt/**", negated: true },
            { base: scanBase, pattern: "build/**", negated: true },
          ],
        });
        cached = scanner.scan() as string[];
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
                contents: rebaseCssPackageUrls(outCss, args.path, rootDir),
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

/**
 * Auto-detects Vue (`@vue/compiler-sfc`), Svelte (`svelte/compiler`) or Solid (`solid-js` + `babel-preset-solid`) in `rootDir`
 * when not already registered in `existingPlugins`.
 */
export function loadAutoFrameworkPlugins(
  rootDir: string,
  existingPlugins: BunPlugin[] = [],
): BunPlugin[] {
  const names = new Set(existingPlugins.map((p) => p.name));
  const auto: BunPlugin[] = [];
  if (!names.has("extkit-vue")) {
    try {
      resolveInstalled("@vue/compiler-sfc", rootDir);
      auto.push(vuePlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-svelte")) {
    try {
      resolveInstalled("svelte/compiler", rootDir);
      auto.push(sveltePlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-solid")) {
    // Solid's JSX needs its own Babel preset; without it the default (React) JSX transform would be used.
    try {
      resolveInstalled("solid-js", rootDir);
      resolveInstalled("babel-preset-solid", rootDir);
      resolveInstalled("@babel/core", rootDir);
      auto.push(solidPlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-unocss")) {
    try {
      resolveInstalled("@unocss/core", rootDir);
      auto.push(unocssPlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-tailwind")) {
    let hasTw = false;
    try {
      resolveInstalled("bun-plugin-tailwind", rootDir);
      hasTw = true;
    } catch { /* ignore */ }
    if (!hasTw) {
      try {
        resolveInstalled("@tailwindcss/postcss", rootDir);
        auto.push(tailwindPlugin(rootDir));
        hasTw = true;
      } catch { /* ignore */ }
    }
    if (!hasTw) {
      try {
        resolveInstalled("@tailwindcss/node", rootDir);
        auto.push(tailwindPlugin(rootDir));
        hasTw = true;
      } catch { /* ignore */ }
    }
    if (!hasTw && tailwindMajor(rootDir) === 3 && isPackageInstalled("postcss", rootDir)) {
      auto.push(tailwindPlugin(rootDir));
    }
  }
  return auto;
}

/** The installed Tailwind's major version (looking from the stylesheet first, then the project), or undefined. */
function tailwindMajor(rootDir: string, fromFile?: string): number | undefined {
  const version = (fromFile ? installedVersion("tailwindcss", dirname(fromFile)) : undefined) ?? installedVersion("tailwindcss", rootDir);
  const major = version ? Number.parseInt(version, 10) : Number.NaN;
  return Number.isNaN(major) ? undefined : major;
}

const TAILWIND_CONFIG_FILES = ["tailwind.config.ts", "tailwind.config.mts", "tailwind.config.cts", "tailwind.config.js", "tailwind.config.mjs", "tailwind.config.cjs"];

/** The nearest `tailwind.config.*` at or above `fromDir` (pages of a monorepo keep their own next to the page). */
function findTailwindConfig(fromDir: string): string | undefined {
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

/**
 * BunPlugin adapter for SolidJS JSX/TSX (requires `@babel/core` + `babel-preset-solid`).
 */
export function solidPlugin(rootDir = process.cwd()): BunPlugin {
  return {
    name: "extkit-solid",
    setup(builder) {
      builder.onLoad({ filter: /\.(jsx|tsx)$/ }, async (args) => {
        const babel = await loadOptional<BabelCoreApi>("@babel/core", rootDir, args.path);
        const solidPreset = await loadOptional("babel-preset-solid", rootDir, args.path);
        if (!babel || !solidPreset) {
          throw new Error("solidPlugin requires `@babel/core` and `babel-preset-solid` to be installed.");
        }
        const source = await Bun.file(args.path).text();
        const isTsx = args.path.endsWith(".tsx");
        const tsPreset = isTsx ? await loadOptional("@babel/preset-typescript", rootDir, args.path) : null;
        const presets: unknown[] = [solidPreset.default ?? solidPreset];
        if (isTsx && !tsPreset) {
          throw new Error(
            `solidPlugin needs \`@babel/preset-typescript\` to compile ${args.path} (TypeScript JSX). Install it with \`bun add -d @babel/preset-typescript\`.`,
          );
        }
        if (tsPreset) {
          presets.push([tsPreset.default ?? tsPreset, { isTSX: true, allExtensions: true }]);
        }
        const transformed = await babel.transformAsync(source, {
          filename: args.path,
          presets,
        });
        return { contents: transformed?.code ?? source, loader: "js" };
      });
    },
  };
}

/**
 * BunPlugin adapter for UnoCSS (`@unocss/core`).
 */
export function unocssPlugin(rootDir = process.cwd()): BunPlugin {
  return {
    name: "extkit-unocss",
    setup(builder) {
      builder.onResolve({ filter: /^(?:virtual:)?uno\.css$/ }, () => ({
        path: "virtual:uno.css",
        namespace: "extkit-unocss",
      }));
      builder.onLoad({ filter: /^(?:virtual:)?uno\.css$/, namespace: "extkit-unocss" }, async () => {
        const unocss = await loadOptional<UnocssCoreApi>("@unocss/core", rootDir);
        if (!unocss) {
          throw new Error("unocssPlugin requires `@unocss/core` to be installed.");
        }
        const absRoot = resolve(rootDir);
        let userUnoConfig: Record<string, unknown> = {};
        for (const cfgFile of ["uno.config.ts", "uno.config.mts", "uno.config.js", "uno.config.mjs"]) {
          const cfgPath = join(absRoot, cfgFile);
          if (existsSync(cfgPath)) {
            try {
              const mod = await import(cfgPath);
              userUnoConfig = (mod.default ?? mod ?? {}) as Record<string, unknown>;
            } catch { /* ignore */ }
            break;
          }
        }
        if (!userUnoConfig.presets) {
          const presetUno =
            (await loadOptional<UnocssPresetApi>("@unocss/preset-uno", rootDir)) ??
            (await loadOptional<UnocssPresetApi>("unocss/preset-uno", rootDir));
          if (presetUno) {
            const fn = presetUno.default ?? presetUno.presetUno ?? presetUno;
            if (typeof fn === "function") userUnoConfig = { ...userUnoConfig, presets: [fn()] };
          }
        }
        const generator = await unocss.createGenerator(userUnoConfig);
        const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,vue,svelte,html,md,mdx,astro}");
        const chunks: string[] = [];
        for await (const rel of glob.scan(absRoot)) {
          const norm = rel.replaceAll("\\", "/");
          if (
            norm.startsWith("node_modules/") ||
            norm.startsWith("dist/") ||
            norm.startsWith(".extension/") ||
            norm.startsWith(".extkit/") ||
            norm.startsWith(".git/") ||
            norm.startsWith("test/") ||
            norm.startsWith("tests/") ||
            norm.startsWith("bench/") ||
            norm.startsWith("examples/")
          ) {
            continue;
          }
          chunks.push(await Bun.file(join(absRoot, rel)).text());
        }
        const { css } = await generator.generate(chunks.join("\n"));
        return { contents: css, loader: "css" };
      });
    },
  };
}

/** Words that cannot be the name of an export. */
const RESERVED_WORDS = new Set([
  "default", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "delete", "do", "else", "enum",
  "export", "extends", "false", "finally", "for", "function", "if", "implements", "import", "in", "instanceof", "interface",
  "let", "new", "null", "package", "private", "protected", "public", "return", "static", "super", "switch", "this", "throw",
  "true", "try", "typeof", "var", "void", "while", "with", "yield", "arguments", "eval", "__locale",
]);

/**
 * Source of the module that unpacks a packed locale. It inflates synchronously (a small deflate decoder), so a packed
 * locale is an ordinary module with no top-level await: it can sit in a classic background script, and named JSON
 * imports work. Exported so a test can run it.
 */
const PACKED_LOCALE_DECODER = `const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const CLORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
function table(lens) {
  const count = new Uint16Array(16), offs = new Uint16Array(16), symbols = new Uint16Array(lens.length);
  for (let i = 0; i < lens.length; i++) count[lens[i]]++;
  count[0] = 0;
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
  for (let s = 0; s < lens.length; s++) if (lens[s]) symbols[offs[lens[s]]++] = s;
  return { count, symbols };
}
function inflate(src) {
  let pos = 0;
  const out = [];
  const bits = (n) => { let v = 0; for (let i = 0; i < n; i++) { v |= ((src[pos >> 3] >> (pos & 7)) & 1) << i; pos++; } return v; };
  const sym = (t) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = t.count[len];
      if (code - c < first) return t.symbols[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error("bad packed locale");
  };
  let last;
  do {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      pos = (pos + 7) & ~7;
      const p = pos >> 3, len = src[p] | (src[p + 1] << 8);
      for (let i = 0; i < len; i++) out.push(src[p + 4 + i]);
      pos = (p + 4 + len) * 8;
      continue;
    }
    let lt, dt;
    if (type === 1) {
      const l = new Uint8Array(288);
      l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
      lt = table(l); dt = table(new Uint8Array(30).fill(5));
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CLORD[i]] = bits(3);
      const clt = table(cl), lens = new Uint8Array(hlit + hdist);
      let i = 0;
      while (i < lens.length) {
        const s = sym(clt);
        if (s < 16) lens[i++] = s;
        else {
          let rep, val = 0;
          if (s === 16) { val = lens[i - 1]; rep = 3 + bits(2); } else if (s === 17) rep = 3 + bits(3); else rep = 11 + bits(7);
          while (rep--) lens[i++] = val;
        }
      }
      lt = table(lens.subarray(0, hlit)); dt = table(lens.subarray(hlit));
    } else throw new Error("bad packed locale");
    for (;;) {
      let s = sym(lt);
      if (s < 256) out.push(s);
      else if (s === 256) break;
      else {
        s -= 257;
        const len = LBASE[s] + bits(LEXT[s]), d = sym(dt), dist = DBASE[d] + bits(DEXT[d]);
        for (let k = 0; k < len; k++) out.push(out[out.length - dist]);
      }
    }
  } while (!last);
  return Uint8Array.from(out);
}
export function decodePackedLocale(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(inflate(bytes)));
}
`;

/**
 * Compresses lazy-imported locale JSON files (`locales/*.json`) using `Bun.deflateSync()`
 * and decodes them at runtime via `DecompressionStream("deflate-raw")`, avoiding multi-megabyte
 * uncompressed UTF-8 JS object literals in extension bundles.
 */
export function packedLocalesPlugin(
  options: { filter?: RegExp; exclude?: string[]; minBytes?: number; rootDir?: string } = {},
): BunPlugin {
  const filter = options.filter ?? /[\\/]locales[\\/].+\.json$/;
  const exclude = new Set((options.exclude ?? ["en.json"]).map((s) => s.toLowerCase()));
  const minBytes = options.minBytes ?? 1024;
  const cacheDir = join(options.rootDir ?? process.cwd(), ".extkit", "cache", "locales");
  const decodeId = "extkit:packed-locale-decode";
  return {
    name: "extkit-packed-locales",
    setup(builder) {
      builder.onResolve({ filter: /^extkit:packed-locale-decode$/ }, () => ({
        path: decodeId,
        namespace: "extkit-packed-locale-decode",
      }));

      builder.onLoad({ filter: /.*/, namespace: "extkit-packed-locale-decode" }, () => ({
        contents: PACKED_LOCALE_DECODER,
        loader: "js",
      }));

      builder.onLoad({ filter }, async (args) => {
        const fileName = (args.path.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase();
        if (exclude.has(fileName)) return undefined;
        const raw = await Bun.file(args.path).text();
        const cacheFile = join(cacheDir, `${Bun.hash(raw).toString(36)}-${minBytes}.b64`);
        let b64: string | undefined;
        if (existsSync(cacheFile)) {
          try {
            const cached = readFileSync(cacheFile, "utf8");
            if (cached) b64 = cached;
          } catch { /* ignore */ }
        }
        if (!b64) {
          let minified: string;
          try {
            minified = JSON.stringify(JSON.parse(raw));
          } catch {
            return undefined;
          }
          const rawBytes = new TextEncoder().encode(minified);
          if (rawBytes.length < minBytes) return undefined;
          const deflated = Bun.deflateSync(rawBytes, { level: 6 });
          if (deflated.length >= rawBytes.length) return undefined;
          b64 = Buffer.from(deflated).toString("base64");
          try {
            mkdirSync(cacheDir, { recursive: true });
            writeFileSync(cacheFile, b64, "utf8");
          } catch { /* ignore */ }
        }
        // Named exports for the top-level keys that can be names (`import { greeting } from "./de.json"`), as JSON imports allow.
        let names: string[] = [];
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            names = Object.keys(parsed).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && !RESERVED_WORDS.has(k));
          }
        } catch { /* the plugin only reaches here for valid JSON */ }
        const named = names.map((k) => `export const ${k} = __locale.${k};`).join("\n");
        return {
          contents: `import { decodePackedLocale } from ${JSON.stringify(decodeId)};\nconst __locale = decodePackedLocale(${JSON.stringify(b64)});\nexport default __locale;\n${named}\n`,
          loader: "js",
        };
      });
    },
  };
}
