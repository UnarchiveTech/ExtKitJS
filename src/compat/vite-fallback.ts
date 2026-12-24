import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { autoImportsSource } from "../build/bundler-plugins";
import { resolveRuntimeModule } from "../util/runtime-resolve";
import type { BuiltContentOutput, ManifestBuildInputs } from "../build/manifest";
import type { DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";

/** `#imports` (the WXT-style virtual module) for the vite fallback, the same helpers the default bundler gives it. */
export function createViteAutoImportsPlugin() {
  const id = "\0extkit-virtual-imports";
  const source = autoImportsSource(resolveRuntimeModule("client"));
  return {
    name: "extkit-vite-auto-imports",
    enforce: "pre" as const,
    resolveId(spec: string) {
      return spec === "#imports" ? id : null;
    },
    load(loaded: string) {
      return loaded === id ? source : null;
    },
  };
}

function createViteRpcClientPlugin() {
  const clientEntry = resolveRuntimeModule("client");
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  return {
    name: "extkit-vite-rpc-client",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (!/\.rpc\.[cm]?[tj]sx?$/.test(id)) return null;
      const { exports } = transpiler.scan(code);
      const fileBase = (id.replaceAll("\\", "/").split("/").pop() ?? "rpc").replace(
        /\.rpc\.[cm]?[tj]sx?$/,
        "",
      );
      const stripped = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      const regMatch = stripped.match(/registerRpcService\(\s*["'`]([^"'`]+)["'`]/);
      const serviceName = regMatch?.[1] ?? fileBase;
      const hasDefault = /export\s+default\s+registerRpcService\b/.test(stripped);
      const serviceConstMatch = stripped.match(
        /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*registerRpcService\b/,
      );
      const serviceConst = serviceConstMatch?.[1];
      const methodNames = exports.filter((e) => e !== "default" && e !== serviceConst);
      return [
        `import { createRpcClient } from ${JSON.stringify(clientEntry)};`,
        `const __client = createRpcClient(${JSON.stringify(serviceName)});`,
        ...(hasDefault ? [`export default __client;`] : []),
        ...(serviceConst ? [`export const ${serviceConst} = __client;`] : []),
        ...methodNames.map(
          (name) => `export const ${name} = (...args) => __client[${JSON.stringify(name)}](...args);`,
        ),
      ].join("\n");
    },
  };
}

export interface ViteFallbackOutputs {
  emittedOutputs: string[];
  backgroundFile?: string | undefined;
  htmlFiles: ManifestBuildInputs["htmlFiles"];
  unlistedHtmlFiles: string[];
  unlistedJsFiles: string[];
  contentOutputs: BuiltContentOutput[];
  hasWasm: boolean;
}

/**
 * Optional escape-hatch bundler using `vite` (when `bundler: "vite"` is set in `extkit.config.ts`).
 * Keeps Vite as an optional user-installed peer dependency without slowing down default Bun builds.
 */
export async function buildWithViteFallback(
  config: ResolvedExtkitConfig,
  entrypoints: DiscoveredEntrypoint[],
): Promise<ViteFallbackOutputs> {
  let vite: { build(config: Record<string, unknown>): Promise<unknown> };
  try {
    const req = createRequire(join(config.rootDir, "package.json"));
    vite = await import(req.resolve("vite"));
  } catch {
    throw new Error(
      `bundler: "vite" requires \`vite\` to be installed in ${config.rootDir}.`,
    );
  }

  const emittedOutputs: string[] = [];
  const bgEntries = entrypoints.filter((e) => e.kind === "background");
  const htmlEntries = entrypoints.filter((e) => e.isHtml);
  const contentEntries = entrypoints.filter((e) => e.kind === "content");
  const unlistedJsEntries = entrypoints.filter((e) => e.kind === "unlisted" && !e.isHtml);

  let backgroundFile: string | undefined;
  const htmlFiles: ManifestBuildInputs["htmlFiles"] = {};
  const unlistedHtmlFiles: string[] = [];
  const contentOutputs: BuiltContentOutput[] = [];

  if (bgEntries.length > 0) {
    const bg = bgEntries[0]!;
    const bgFmt = config.manifestVersion === 2 && config.browser !== "firefox" ? "iife" : "es";
    await vite.build({
      root: config.entrypointsDir,
      logLevel: "silent",
      plugins: [createViteAutoImportsPlugin()],
      build: {
        outDir: config.outDir,
        emptyOutDir: false,
        lib: {
          entry: bg.inputPath,
          formats: [bgFmt],
          name: bgFmt === "iife" ? "extkit_background" : undefined,
          fileName: () => "background.js",
        },
      },
    });
    backgroundFile = join(config.outDir, "background.js");
    emittedOutputs.push(backgroundFile);
  }

  if (htmlEntries.length > 0) {
    const inputMap: Record<string, string> = {};
    for (const h of htmlEntries) inputMap[h.name] = h.inputPath;
    await vite.build({
      root: config.entrypointsDir,
      logLevel: "silent",
      plugins: [createViteAutoImportsPlugin(), createViteRpcClientPlugin()],
      build: {
        outDir: config.outDir,
        emptyOutDir: false,
        rollupOptions: { input: inputMap },
      },
    });
    for (const h of htmlEntries) {
      const outPath = join(config.outDir, `${h.name}.html`);
      const altPath = join(config.outDir, h.name, "index.html");
      const finalPath = (await Bun.file(outPath).exists()) ? outPath : altPath;
      emittedOutputs.push(finalPath);
      if (h.kind !== "unlisted") {
        htmlFiles[h.kind as keyof typeof htmlFiles] = finalPath;
      } else {
        unlistedHtmlFiles.push(finalPath);
      }
    }
  }

  for (const cs of contentEntries) {
    const csOutDir = join(config.outDir, "content-scripts");
    await vite.build({
      root: config.entrypointsDir,
      logLevel: "silent",
      plugins: [createViteAutoImportsPlugin(), createViteRpcClientPlugin()],
      build: {
        outDir: csOutDir,
        emptyOutDir: false,
        lib: {
          entry: cs.inputPath,
          formats: ["iife"],
          name: `extkit_${cs.name.replace(/[^a-zA-Z0-9_]/g, "_")}`,
          fileName: () => `${cs.name}.js`,
        },
      },
    });
    const jsPath = join(csOutDir, `${cs.name}.js`);
    emittedOutputs.push(jsPath);
    const css: string[] = [];
    for (const cssCandidate of [join(csOutDir, `${cs.name}.css`), join(csOutDir, "style.css")]) {
      if (await Bun.file(cssCandidate).exists()) {
        css.push(cssCandidate);
        emittedOutputs.push(cssCandidate);
      }
    }
    contentOutputs.push({ entry: cs, js: [jsPath], css, assets: [] });
  }

  const unlistedJsFiles: string[] = [];
  for (const u of unlistedJsEntries) {
    await vite.build({
      root: config.entrypointsDir,
      logLevel: "silent",
      plugins: [createViteAutoImportsPlugin()],
      build: {
        outDir: config.outDir,
        emptyOutDir: false,
        lib: {
          entry: u.inputPath,
          formats: ["iife"],
          name: `extkit_${u.name.replace(/[^a-zA-Z0-9_]/g, "_")}`,
          fileName: () => `${u.name}.js`,
        },
      },
    });
    const outFile = join(config.outDir, `${basename(u.name)}.js`);
    unlistedJsFiles.push(outFile);
    emittedOutputs.push(outFile);
  }

  const wasmGlob = new Bun.Glob("**/*.wasm");
  for await (const rel of wasmGlob.scan(config.outDir)) {
    const abs = join(config.outDir, rel);
    if (!emittedOutputs.includes(abs)) emittedOutputs.push(abs);
  }

  return {
    emittedOutputs,
    backgroundFile,
    htmlFiles,
    unlistedHtmlFiles,
    unlistedJsFiles,
    contentOutputs,
    hasWasm: emittedOutputs.some((p) => p.endsWith(".wasm")),
  };
}
