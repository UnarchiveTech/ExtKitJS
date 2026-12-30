// Builds the Bun plugin lists each pass uses (alias, auto-imports, framework and user plugins, compat shims).
// Split out of build.ts.
import { join, resolve } from "node:path";
import type { BunPlugin } from "bun";
import {
  createAliasPlugin,
  createAutoImportsPlugin,
  createContentScriptNoContextPlugin,
  createExtensionAssetsPlugin,
  createJsoncPlugin,
  createMainWorldAssetsPlugin,
  createMonorepoPackageFallbackPlugin,
  createPublicPassthroughPlugin,
  createQueryImportsPlugin,
} from "./bundler-plugins";
import { resolveRuntimeModule } from "../util/runtime-resolve";
import type { BuildOptions, BuildSessionCache } from "./index";
import { detectExtensionJsRspackWarning } from "../migrate/extensionjs-migrate";
import { compileTailwindStylesheet, loadAutoFrameworkPlugins, loadBunTailwindPlugin } from "../frameworks";
import { createPlasmoCompatPlugin, detectPlasmoFeatureWarnings, isPlasmoProject } from "../compat/plasmo";
import { createRpcPlugin } from "./rpc-plugin";
import type { ExtkitPlugin, ResolvedExtkitConfig } from "../types";

export interface BuildPluginSets {
  /** `?worker` imports found while bundling, to be built later (input path to output name). */
  workerEntries: Map<string, string>;
  /** `?script` imports found while bundling. */
  scriptEntries: Map<string, { outName: string; isModule: boolean }>;
  bgPlugins: ExtkitPlugin[];
  basePlugins: ExtkitPlugin[];
  basePluginsNoAssets: ExtkitPlugin[];
  clientPlugins: ExtkitPlugin[];
  mainWorldClientPlugins: ExtkitPlugin[];
}

/** Also prints the Plasmo and Extension.js compatibility warnings, once per build. */
export async function createBuildPluginSets(
  config: ResolvedExtkitConfig,
  options: Pick<BuildOptions, "plugins" | "changedFiles">,
  cache: BuildSessionCache | undefined,
): Promise<BuildPluginSets> {
  let autoTailwind: Awaited<ReturnType<typeof loadBunTailwindPlugin>>;
  if (cache?.tailwindPlugins?.has(config.rootDir)) {
    autoTailwind = cache.tailwindPlugins.get(config.rootDir);
  } else {
    // A dev rebuild (the watcher reported which files changed) keeps the class scan from the build before.
    const scanning =
      cache && options.changedFiles
        ? { scans: (cache.tailwindScans ??= new Map()), changed: options.changedFiles.map((f) => resolve(config.rootDir, f)) }
        : cache
          ? { scans: (cache.tailwindScans ??= new Map()), changed: undefined }
          : undefined;
    autoTailwind = await loadBunTailwindPlugin(config.rootDir, config.alias, scanning);
    cache?.tailwindPlugins?.set(config.rootDir, autoTailwind);
  }
  const existingPluginList = [...config.plugins, ...(options.plugins ?? [])];
  let autoFrameworks = cache?.autoFrameworks?.get(config.rootDir);
  if (!autoFrameworks) {
    autoFrameworks = loadAutoFrameworkPlugins(config.rootDir, existingPluginList);
    cache?.autoFrameworks?.set(config.rootDir, autoFrameworks);
  }
  const isPlasmo = isPlasmoProject(config.rootDir);
  if (isPlasmo && !config.suppressWarnings) {
    for (const warn of detectPlasmoFeatureWarnings(config.rootDir)) {
      console.warn(warn);
    }
  }
  if (!config.suppressWarnings) {
    const rspackWarn = detectExtensionJsRspackWarning(config.rootDir);
    if (rspackWarn) console.warn(rspackWarn);
  }
  const plasmoPlugins = isPlasmo
    ? [createPlasmoCompatPlugin(config.rootDir)]
    : [];
  const jsxInJsPlugin: BunPlugin = {
    name: "extkit-jsx-in-js",
    setup(b) {
      b.onLoad({ filter: /\.js$/ }, async (args) => {
        if (args.path.includes("node_modules")) return undefined;
        const text = await Bun.file(args.path).text();
        if (/<[A-Za-z][A-Za-z0-9.]*(\s|\/|>)/.test(text) && (/(?:return|=>)\s*(?:\(|<)/.test(text) || /className=|React\./.test(text))) {
          return { contents: text, loader: "jsx" };
        }
        return undefined;
      });
    },
  };
  const workerEntries = new Map<string, string>();
  const scriptEntries = new Map<string, { outName: string; isModule: boolean }>();
  const wxtModulesCompatPlugin: BunPlugin = {
    name: "extkit-wxt-modules-compat",
    setup(b) {
      b.onResolve({ filter: /^@wxt-dev\/(browser|storage|i18n|analytics|webextension-polyfill)$/ }, (args) => ({
        path: args.path,
        namespace: "extkit-wxt-runtime",
      }));
      b.onLoad({ filter: /.*/, namespace: "extkit-wxt-runtime" }, (args) => {
        const clientEntry = resolveRuntimeModule("client");
        const storageEntry = resolveRuntimeModule("storage");
        if (args.path === "@wxt-dev/storage") {
          return { contents: `export { storage } from ${JSON.stringify(storageEntry)};\n`, loader: "ts" };
        }
        if (args.path === "@wxt-dev/i18n") {
          return {
            contents: `import { i18n } from ${JSON.stringify(clientEntry)};\nexport { i18n };\nexport const createI18n = () => i18n;\n`,
            loader: "ts",
          };
        }
        if (args.path === "@wxt-dev/analytics") {
          const analyticsEntry = resolveRuntimeModule("analytics");
          return { contents: `export { analytics, createAnalytics } from ${JSON.stringify(analyticsEntry)};\n`, loader: "ts" };
        }
        return {
          contents: `import { browser } from ${JSON.stringify(clientEntry)};\nexport { browser };\nexport default browser;\n`,
          loader: "ts",
        };
      });
      b.onResolve(
        { filter: /^@wxt-dev\/(module-react|module-vue|module-svelte|module-solid|unocss|auto-icons|analytics\/module)$/ },
        (args) => ({ path: args.path, namespace: "extkit-wxt-module" }),
      );
      b.onLoad({ filter: /.*/, namespace: "extkit-wxt-module" }, (args) => ({
        contents: `export default { name: ${JSON.stringify(args.path)}, setup() {} };\n`,
        loader: "ts",
      }));
    },
  };
  const polyfillPlugins: BunPlugin[] = config.polyfill
    ? [
        {
          name: "extkit-global-polyfill",
          setup(b) {
            const clientEntry = resolveRuntimeModule("client");
            b.onResolve({ filter: /^virtual:extkit-polyfill$/ }, () => ({
              path: "virtual:extkit-polyfill",
              namespace: "extkit-polyfill",
            }));
            b.onLoad({ filter: /.*/, namespace: "extkit-polyfill" }, () => ({
              contents: `import { browser as __bextBrowser } from ${JSON.stringify(clientEntry)};\nif (typeof (globalThis as any).browser === "undefined") (globalThis as any).browser = __bextBrowser;\n`,
              loader: "ts",
            }));
            b.onLoad({ filter: /\.(ts|tsx|js|jsx|mts|mjs)$/ }, async (args) => {
              const norm = args.path.replaceAll("\\", "/");
              const entryDirNorm = config.entrypointsDir.replaceAll("\\", "/");
              if (!norm.startsWith(entryDirNorm + "/")) return undefined;
              const src = await Bun.file(args.path).text();
              if (src.includes("virtual:extkit-polyfill")) return undefined;
              const loader = args.path.endsWith(".tsx")
                ? "tsx"
                : args.path.endsWith(".jsx")
                  ? "jsx"
                  : args.path.endsWith(".js") || args.path.endsWith(".mjs")
                    ? "js"
                    : "ts";
              return { contents: `import "virtual:extkit-polyfill";\n${src}`, loader };
            });
          },
        },
      ]
    : [];
  const scriptPluginsNoAssets = [
    createContentScriptNoContextPlugin(config.entrypointsDir, Boolean(config.polyfill)),
    createAliasPlugin(config.alias),
    createAutoImportsPlugin(),
    createJsoncPlugin(),
    createQueryImportsPlugin(workerEntries, config.rootDir, config.alias, scriptEntries, (css, file) =>
      compileTailwindStylesheet(css, file, config.rootDir),
    ),
    jsxInJsPlugin,
    wxtModulesCompatPlugin,
    ...polyfillPlugins,
    ...plasmoPlugins,
    ...config.plugins,
    ...(options.plugins ?? []),
    createMonorepoPackageFallbackPlugin(config.rootDir),
  ];
  const basePluginsNoAssets = [
    createPublicPassthroughPlugin([
      ...(config.publicDir ? [config.publicDir] : []),
      join(config.rootDir, "public"),
      join(config.srcDir, "public"),
      join(config.rootDir, "assets"),
    ]),
    ...(autoTailwind ? [autoTailwind] : []),
    ...autoFrameworks,
    jsxInJsPlugin,
    ...scriptPluginsNoAssets,
  ];
  const bgPlugins = [createExtensionAssetsPlugin(config.rootDir), ...scriptPluginsNoAssets];
  const basePlugins = [createExtensionAssetsPlugin(config.rootDir), ...basePluginsNoAssets];
  const clientPlugins = [...basePlugins, createRpcPlugin("client")];
  const mainWorldClientPlugins = [
    createMainWorldAssetsPlugin(config.rootDir),
    ...basePluginsNoAssets,
    createRpcPlugin("main-world"),
  ];

  return {
    workerEntries,
    scriptEntries,
    bgPlugins,
    basePlugins,
    basePluginsNoAssets,
    clientPlugins,
    mainWorldClientPlugins,
  };
}
