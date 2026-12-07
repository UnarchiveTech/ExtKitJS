import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import type { BunPlugin } from "bun";

async function loadOptional(id: string, rootDir = process.cwd()): Promise<any> {
  try {
    const req = createRequire(join(rootDir, "package.json"));
    const resolved = req.resolve(id);
    return await import(resolved);
  } catch {
    try {
      return await import(/* @vite-ignore */ id);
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
        const sfc = await loadOptional("@vue/compiler-sfc", rootDir);
        if (!sfc) {
          throw new Error("vuePlugin requires `@vue/compiler-sfc` to be installed.");
        }
        const source = await Bun.file(args.path).text();
        const { descriptor } = sfc.parse(source, { filename: args.path });
        const id = Bun.hash(args.path).toString(36);

        let code = "";
        let bindings: Record<string, any> | undefined;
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
            scoped: descriptor.styles?.some((s: any) => Boolean(s.scoped)) ?? false,
            compilerOptions: bindings ? { bindingMetadata: bindings } : undefined,
          });
          code += tpl.code + "\n__sfc__.render = render;\n";
        }

        if (descriptor.styles?.length) {
          const hasScoped = descriptor.styles.some((s: any) => Boolean(s.scoped));
          const cssModules: Record<string, Record<string, string>> = {};
          const compiledCss = descriptor.styles
            .map((s: any) => {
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
                    `Vue style compile error in ${args.path}: ${res.errors.map((e: any) => e?.message ?? String(e)).join("; ")}`,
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
  let compilerPromise: Promise<any> | undefined;
  const getCompiler = () => (compilerPromise ??= loadOptional("svelte/compiler", rootDir));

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
        const compiler = await getCompiler();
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
          } catch {}
        }

        let source = rawSource;
        if (typeof compiler.preprocess === "function") {
          const pre = await compiler.preprocess(
            source,
            {
              script({ content, attributes }: { content: string; attributes: Record<string, any> }) {
                if (attributes?.lang === "ts") {
                  return { code: tsTranspiler.transformSync(content) };
                }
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
        } catch {}
        if (cssCode) {
          const cssId = `${args.path}?svelte-style.css`;
          virtualCss.set(cssId, cssCode);
          jsCode = `import ${JSON.stringify(cssId)};\n${jsCode}`;
        }
        return { contents: jsCode, loader: "js" };
      });

      builder.onLoad({ filter: /\.svelte\.(ts|js|mts|mjs)$/ }, async (args) => {
        const compiler = await getCompiler();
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
    const resolved = Bun.resolveSync("bun-plugin-tailwind", rootDir);
    const mod = await import(resolved);
    const plugin = mod?.default ?? mod;
    if (plugin && typeof plugin.setup === "function") {
      const inner = plugin as BunPlugin;
      const onLoadCache = new Map<string, Promise<any>>();
      return {
        name: inner.name,
        setup(builder) {
          const proxiedBuilder = {
            ...builder,
            onResolve: builder.onResolve.bind(builder),
            onLoad(filter: any, cb: any) {
              return builder.onLoad(filter, async (args: any) => {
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
                    } catch {}
                    const res = await cb(effectiveArgs);
                    if (res && typeof res.contents === "string" && (res.loader === "css" || !res.loader)) {
                      return {
                        ...res,
                        contents: rebaseCssPackageUrls(res.contents, basePathForRebase, rootDir),
                      };
                    }
                    return res;
                  })();
                  onLoadCache.set(key, pending);
                }
                return pending;
              });
            },
          };
          return inner.setup(proxiedBuilder as any);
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
    const nodeResolved = Bun.resolveSync("@tailwindcss/node", rootDir);
    const oxideResolved = Bun.resolveSync("@tailwindcss/oxide", rootDir);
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
 * Auto-detects Vue (`@vue/compiler-sfc`) or Svelte (`svelte/compiler`) in `rootDir`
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
      Bun.resolveSync("@vue/compiler-sfc", rootDir);
      auto.push(vuePlugin(rootDir));
    } catch {}
  }
  if (!names.has("extkit-svelte")) {
    try {
      Bun.resolveSync("svelte/compiler", rootDir);
      auto.push(sveltePlugin(rootDir));
    } catch {}
  }
  if (!names.has("extkit-unocss")) {
    try {
      Bun.resolveSync("@unocss/core", rootDir);
      auto.push(unocssPlugin(rootDir));
    } catch {}
  }
  if (!names.has("extkit-tailwind")) {
    let hasTw = false;
    try {
      Bun.resolveSync("bun-plugin-tailwind", rootDir);
      hasTw = true;
    } catch {}
    if (!hasTw) {
      try {
        Bun.resolveSync("@tailwindcss/postcss", rootDir);
        auto.push(tailwindPlugin(rootDir));
        hasTw = true;
      } catch {}
    }
    if (!hasTw) {
      try {
        Bun.resolveSync("@tailwindcss/node", rootDir);
        auto.push(tailwindPlugin(rootDir));
      } catch {}
    }
  }
  return auto;
}

/**
 * BunPlugin adapter for Tailwind CSS v4 (`@tailwindcss/postcss` or `tailwindcss` if installed).
 */
export function tailwindPlugin(rootDir = process.cwd()): BunPlugin {
  const cssCache = new Map<string, string>();
  return {
    name: "extkit-tailwind",
    setup(builder) {
      builder.onLoad({ filter: /\.css$/ }, async (args) => {
        const css = await Bun.file(args.path).text();
        if (!css.includes('@import "tailwindcss"') && !css.includes("@tailwind")) {
          return { contents: css, loader: "css" };
        }
        const cacheKey = `${args.path}:${Bun.hash(css)}`;
        const cached = cssCache.get(cacheKey);
        if (cached !== undefined) {
          return { contents: cached, loader: "css" };
        }
        const postcss = await loadOptional("postcss", rootDir);
        const tw = await loadOptional("@tailwindcss/postcss", rootDir);
        if (postcss && tw) {
          const processed = await postcss([tw.default()]).process(css, { from: args.path });
          cssCache.set(cacheKey, processed.css);
          return { contents: processed.css, loader: "css" };
        }
        const twNode = await loadOptional("@tailwindcss/node", rootDir);
        if (twNode && typeof twNode.compile === "function") {
          const compiled = await twNode.compile(css, { base: dirname(args.path), onDependency: () => {} });
          if (compiled && typeof compiled.build === "function") {
            const outCss = compiled.build([]);
            cssCache.set(cacheKey, outCss);
            return { contents: outCss, loader: "css" };
          }
        }
        return { contents: css, loader: "css" };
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
        const babel = await loadOptional("@babel/core", rootDir);
        const solidPreset = await loadOptional("babel-preset-solid", rootDir);
        if (!babel || !solidPreset) {
          throw new Error("solidPlugin requires `@babel/core` and `babel-preset-solid` to be installed.");
        }
        const source = await Bun.file(args.path).text();
        const isTsx = args.path.endsWith(".tsx");
        const tsPreset = isTsx ? await loadOptional("@babel/preset-typescript", rootDir) : null;
        const presets: any[] = [solidPreset.default ?? solidPreset];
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
        const unocss = await loadOptional("@unocss/core", rootDir);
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
            } catch {}
            break;
          }
        }
        if (!userUnoConfig.presets) {
          const presetUno =
            (await loadOptional("@unocss/preset-uno", rootDir)) ??
            (await loadOptional("unocss/preset-uno", rootDir));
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
        contents: `export async function decodePackedLocale(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ds = new DecompressionStream("deflate-raw");
  const w = ds.writable.getWriter();
  w.write(bytes);
  w.close();
  return JSON.parse(await new Response(ds.readable).text());
}
`,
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
          } catch {}
        }
        if (!b64) {
          let minified = raw;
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
          } catch {}
        }
        return {
          contents: `import { decodePackedLocale } from ${JSON.stringify(decodeId)};\nexport default await decodePackedLocale(${JSON.stringify(b64)});\n`,
          loader: "js",
        };
      });
    },
  };
}
