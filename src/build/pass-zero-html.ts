// Zero-HTML pass: UI entrypoints written as a bare script or component (`popup.tsx`, `options.vue`, ...)
// get a generated HTML page and mount file under `.extkit/zero-html/`. Split out of build.ts.
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { BuildPassContext } from "./pass-context";
import { filterPluginsForFormat, formatBuildLogs, svelteConditions } from "./util";
import type { DiscoveredEntrypoint, ExtkitPlugin } from "../types";

export async function runZeroHtmlPass(
  ctx: BuildPassContext,
  input: { entries: DiscoveredEntrypoint[]; plugins: ExtkitPlugin[]; devReloadPort: number | undefined },
): Promise<void> {
  const { config, state, envDefine } = ctx;
  const { entries, plugins: clientPlugins, devReloadPort } = input;
  if (entries.length === 0) return;
  const zeroHtmlDir = join(config.rootDir, ".extkit", "zero-html");
  await mkdir(zeroHtmlDir, { recursive: true });
  const generatedHtmlPaths: string[] = [];

  for (const entry of entries) {
    const mountPath = join(zeroHtmlDir, `${entry.kind}.mount.ts`);
    const htmlPath = join(zeroHtmlDir, `${entry.kind}.html`);
    const targetImport = JSON.stringify(entry.inputPath.replaceAll("\\", "/"));

    let mountCode: string;
    if (entry.inputPath.endsWith(".vue")) {
      mountCode = `import { createApp } from "vue";
import App from ${targetImport};
createApp(App).mount("#app");
`;
    } else if (entry.inputPath.endsWith(".svelte")) {
      // Svelte 5 has `mount`; Svelte 4 (still common in Plasmo and older projects) builds a class instance.
      mountCode = `import * as svelte from "svelte";
import App from ${targetImport};
const target = document.getElementById("app")!;
if (typeof (svelte as any).mount === "function") (svelte as any).mount(App, { target });
else new (App as any)({ target });
`;
    } else if (entry.inputPath.endsWith(".tsx") || entry.inputPath.endsWith(".jsx")) {
      mountCode = `import * as Mod from ${targetImport};
const App = (Mod as any).default;
if (typeof App === "function") {
  const { createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  createRoot(document.getElementById("app")!).render(createElement(App));
}
`;
    } else {
      mountCode = `import * as Mod from ${targetImport};
if (typeof (Mod as any).default === "function") {
  (Mod as any).default(document.getElementById("app")!);
}
`;
    }

    await Bun.write(mountPath, mountCode);
    await Bun.write(
      htmlPath,
      `<!doctype html>
<html>
  <head><meta charset="UTF-8" /><title>${entry.kind}</title></head>
  <body>
    <div id="app"></div>
    <script type="module" src="./${entry.kind}.mount.ts"></script>
  </body>
</html>
`,
    );
    generatedHtmlPaths.push(htmlPath);
  }

  const result = await Bun.build({
    entrypoints: generatedHtmlPaths,
    root: zeroHtmlDir,
    outdir: config.outDir,
    publicPath: "/",
    target: "browser",
    format: "esm",
    splitting: true,
    ...(devReloadPort ? {} : { minChunkSize: 16 * 1024 }),
    minify: config.minify,
    ...(config.dropConsole ? { drop: ["console"] } : {}),
    sourcemap: config.sourcemap,
    external: config.external,
    ...svelteConditions(config.rootDir),
    reactCompiler: config.reactCompiler,
    plugins: filterPluginsForFormat(clientPlugins, "iife", "html"),
    naming: {
      entry: "[dir]/[name].[ext]",
      // Hashed in dev too: two modules with the same file name (locales/ar.json and locales/background/ar.json, several index.ts) would share one output path.
        chunk: "chunks/[name]-[hash].[ext]",
      asset: "assets/[name]-[hash].[ext]",
    },
    define: {
      ...envDefine,
      "import.meta.env.ENTRYPOINT": JSON.stringify(entries[0]?.name ?? "ui"),
    },
  });

  if (!result.success) {
    throw new Error(`Zero-HTML UI build failed:\n${formatBuildLogs(result.logs)}`);
  }

  for (const out of result.outputs) {
    state.emittedOutputs.push(out.path);
    if (out.path.endsWith(".wasm")) state.hasWasm = true;
    if (out.kind === "entry-point") {
      const base = basename(out.path.replaceAll("\\", "/"));
      const matched = entries.find((e) => `${e.kind}.html` === base);
      if (
        matched &&
        (matched.kind === "popup" ||
          matched.kind === "options" ||
          matched.kind === "sidepanel" ||
          matched.kind === "newtab" ||
          matched.kind === "devtools" ||
          matched.kind === "sandbox" ||
          matched.kind === "offscreen")
      ) {
        state.htmlFiles[matched.kind] = out.path;
      }
    }
  }
}
