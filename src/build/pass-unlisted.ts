// Unlisted script pass: standalone classic scripts built from `*.unlisted.ts` entrypoints.
// Split out of build.ts.
import type { BuildPassContext } from "./pass-context";
import { filterPluginsForFormat, formatBuildLogs, sanitizeIifeImportMeta, svelteConditions } from "./util";
import type { DiscoveredEntrypoint, ExtkitPlugin } from "../types";

export async function runUnlistedPass(
  ctx: BuildPassContext,
  plugins: ExtkitPlugin[],
  entry: DiscoveredEntrypoint,
): Promise<void> {
  const { config, state, envDefine, envObj } = ctx;
  const clientPlugins = plugins;
  const res = await Bun.build({
    entrypoints: [entry.inputPath],
    outdir: config.outDir,
    publicPath: "/",
    target: "browser",
    format: "iife",
    splitting: false,
    minify: config.minify,
    ...(config.dropConsole ? { drop: ["console"] } : {}),
    sourcemap: config.sourcemap,
    external: config.external,
    ...svelteConditions(config.rootDir),
    reactCompiler: config.reactCompiler,
    plugins: filterPluginsForFormat(clientPlugins, "iife", "unlisted"),
    naming: { entry: `${entry.name}.[ext]` },
    define: {
      ...envDefine,
      "import.meta.env.ENTRYPOINT": JSON.stringify(entry.name),
    },
  });
  if (!res.success) {
    throw new Error(`Unlisted JS build (${entry.name}) failed:\n${formatBuildLogs(res.logs)}`);
  }
  const uJs: string[] = [];
  for (const out of res.outputs) {
    state.emittedOutputs.push(out.path);
    if (out.path.endsWith(".wasm")) state.hasWasm = true;
    if (out.path.endsWith(".js")) {
      uJs.push(out.path);
      state.unlistedJsFiles.push(out.path);
    }
  }
  await sanitizeIifeImportMeta(uJs, envObj);
}
