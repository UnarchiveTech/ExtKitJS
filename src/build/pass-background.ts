// Background script pass (service worker for MV3, classic script for MV2). Split out of build.ts.
import { dirname, join, relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import type { BuildPassContext } from "./pass-context";
import { createDepTrackerPlugin, filterPluginsForFormat, formatBuildLogs, sanitizeIifeImportMeta } from "./util";
import { outputsFromMetafile } from "./size";
import type { DiscoveredEntrypoint, ExtkitPlugin } from "../types";

export async function runBackgroundPass(
  ctx: BuildPassContext,
  input: {
    entries: DiscoveredEntrypoint[];
    plugins: ExtkitPlugin[];
    /**
     * "classic": an IIFE, or the build fails (Manifest V2, or `background.type: "classic"`).
     * "module": an ES module with `"type": "module"`.
     * "auto": an IIFE, which starts faster, unless the script needs a module; then a module.
     */
    type: "auto" | "classic" | "module";
  },
): Promise<void> {
  const { config, state, envDefine, envObj, buildRootDir } = ctx;
  const { entries, plugins } = input;
  if (entries.length === 0) return;
  const cached = await ctx.tryRestorePass("background");
  if (cached) {
    if (cached.backgroundRel) state.backgroundFile = join(config.outDir, cached.backgroundRel);
    state.backgroundModule = cached.backgroundModule ?? true;
    state.backgroundNote = cached.backgroundNote;
    return;
  }
  const t0 = performance.now();
  const deps = new Set<string>(entries.map((e) => resolve(e.inputPath)));
  const passPlugins = [createDepTrackerPlugin(deps), ...plugins];
  state.pluginReport.push({
    pass: "background",
    backend: "bun",
    plugins: plugins.map((p) => p.name),
  });
  const bgRoot = entries[0]!.inputPath.replaceAll("\\", "/").endsWith("/.extkit/background.ts")
    ? dirname(entries[0]!.inputPath)
    : buildRootDir;
  const buildAs = (format: "esm" | "iife") => Bun.build({
    metafile: true,
    entrypoints: entries.map((e) => e.inputPath),
    root: bgRoot,
    outdir: config.outDir,
    publicPath: "/",
    target: "browser",
    format: format,
    splitting: false,
    minify: config.minify,
    ...(config.dropConsole ? { drop: ["console"] } : {}),
    sourcemap: config.sourcemap,
    external: config.external,
    reactCompiler: config.reactCompiler,
    plugins: filterPluginsForFormat(passPlugins, format, "background"),
    naming: {
      entry: entries.length === 1 ? "background.[ext]" : "[dir]/[name].[ext]",
      asset: "assets/[name]-[hash].[ext]",
    },
    define: {
      ...envDefine,
      "import.meta.env.ENTRYPOINT": JSON.stringify(entries[0]?.name ?? "background"),
    },
  });

  // The locale packer is an ES module plugin, so a project that uses it keeps a module background.
  const needsLocalePacker = input.type === "auto" && plugins.some((p) => p.name === "extkit-packed-locales");
  let note = needsLocalePacker
    ? "module (the locale packer plugin needs a module)"
    : input.type === "module"
      ? "module (background.type is \"module\")"
      : config.manifestVersion === 2
        ? "classic (Manifest V2)"
        : input.type === "classic"
          ? "classic (background.type is \"classic\")"
          : "classic";
  let format: "esm" | "iife" =
    input.type === "module" || (input.type === "auto" && plugins.some((p) => p.name === "extkit-packed-locales")) ? "esm" : "iife";
  // Bun throws when a build has errors (top-level await in an IIFE is one); only the first, classic attempt of "auto" may fall back.
  let bgResult: Awaited<ReturnType<typeof buildAs>> | undefined;
  let classicFailed = false;
  try {
    bgResult = await buildAs(format);
  } catch (err) {
    if (!(input.type === "auto" && format === "iife")) throw err;
    classicFailed = true;
  }
  if (input.type === "auto" && format === "iife") {
    // Top-level await cannot be an IIFE (the build fails), and a classic service worker cannot call import().
    let reason = classicFailed || !bgResult?.success ? "the classic build failed (top-level await, for example, needs a module)" : "";
    if (!reason && bgResult?.success) {
      // `import.meta` is replaced in a classic script, so it must be before the check: it would otherwise fail to parse
      // as a script and be taken for an import() call.
      await sanitizeIifeImportMeta(bgResult.outputs.filter((o) => o.path.endsWith(".js")).map((o) => o.path), envObj);
      for (const out of bgResult.outputs) {
        const found = out.path.endsWith(".js") ? findDynamicImport(out.path, await Bun.file(out.path).text()) : undefined;
        if (found) reason = `it calls import(${found.specifier ?? ""}), which a classic service worker cannot`;
      }
    }

    if (reason) {
      note = `module (${reason})`;
      format = "esm";
      bgResult = await buildAs("esm");
    }
  }
  state.backgroundModule = format === "esm";
  state.backgroundNote = note;
  if (!bgResult) throw new Error("Background build failed");

  if (!bgResult.success) {
    const details = formatBuildLogs(bgResult.logs);
    const hint =
      format === "iife"
        ? "\nNote: a classic background script cannot use top-level await or import(). Remove `background: { type: \"classic\" }` from the config, or use `type: \"module\"` (Manifest V3), to build a module."
        : "";
    throw new Error(`Background build failed:\n${details}${hint}`);
  }

  state.backgroundSizes.push(...outputsFromMetafile(bgResult.metafile));
  const bgJsOutputs: string[] = [];
  const relOutputs: string[] = [];
  let bgWasm = false;
  for (const out of bgResult.outputs) {
    state.emittedOutputs.push(out.path);
    relOutputs.push(relative(config.outDir, out.path).replaceAll("\\", "/"));
    if (out.path.endsWith(".wasm")) {
      state.hasWasm = true;
      bgWasm = true;
    }
    if (out.path.endsWith(".js")) bgJsOutputs.push(out.path);
    if (out.kind === "entry-point" && out.path.endsWith(".js")) {
      state.backgroundFile = out.path;
    }
  }
  if (format === "iife") {
    await sanitizeIifeImportMeta(bgJsOutputs, envObj);
  }
  state.passTimings["background"] = Math.round((performance.now() - t0) * 100) / 100;
  ctx.passCache?.set("background", {
    deps,
    relOutputs,
    backgroundRel: state.backgroundFile ? relative(config.outDir, state.backgroundFile).replaceAll("\\", "/") : undefined,
    backgroundModule: state.backgroundModule,
    backgroundNote: state.backgroundNote,
    hasWasm: bgWasm,
  });
}

/**
 * The first real `import(...)` call in the script, read from the parsed code, so a string such as "too large to import
 * (50 MB)" does not count. `specifier` is the module name when it is a plain string. Code that cannot be parsed but
 * mentions import counts as a call, so the background takes the safe side and becomes a module.
 */
export function findDynamicImport(fileName: string, code: string): { specifier?: string } | undefined {
  if (!code.includes("import")) return undefined;
  let program: unknown;
  try {
    const parsed = parseSync(fileName, code, { sourceType: "script" });
    if (parsed.errors.length > 0) return {};
    program = parsed.program;
  } catch {
    return {};
  }
  let found: { specifier?: string } | undefined;
  const visit = (node: unknown): void => {
    if (found || typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const n = node as { type?: string; source?: { type?: string; value?: unknown } };
    if (n.type === "ImportExpression") {
      found = n.source?.type === "Literal" && typeof n.source.value === "string" ? { specifier: JSON.stringify(n.source.value) } : {};
      return;
    }
    for (const [key, value] of Object.entries(node)) if (key !== "parent") visit(value);
  };
  visit(program);
  return found;
}

export const hasDynamicImport = (fileName: string, code: string): boolean => findDynamicImport(fileName, code) !== undefined;
