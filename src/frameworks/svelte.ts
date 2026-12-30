import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BunPlugin } from "bun";
import { loadOptional } from "./shared";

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

/**
 * BunPlugin adapter for `.svelte` components (requires `svelte` in project).
 */
export function sveltePlugin(rootDir = process.cwd()): BunPlugin {
  const virtualCss = new Map<string, string>();
  // Dead code elimination is off because Svelte 5 reads state for its side effect: `void count;` inside `$effect` is how a
  // component depends on `count`. Bun would drop that line as dead code and the effect would stop re-running.
  const tsTranspiler = new Bun.Transpiler({ loader: "ts", deadCodeElimination: false });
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
        const cacheRevision = `svelte-plugin-v3:${compiler.VERSION ?? "unknown"}:${Bun.version}`;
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
