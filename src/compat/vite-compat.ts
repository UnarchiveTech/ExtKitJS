import { dirname, extname } from "node:path";
import type { BunPlugin, Loader } from "bun";

/** What a plugin `resolveId` hook may answer; `void` covers hooks that fall through without returning. */
type ResolveIdResult = string | { id: string; external?: boolean } | null | undefined | void;
/** What a plugin `load`/`transform` hook may answer. */
type CodeResult = string | { code: string } | null | undefined | void;

export interface ViteLikePlugin {
  name?: string | undefined;
  enforce?: "pre" | "post";
  config?: (config: Record<string, unknown>, env: { mode: string; command: string }) => unknown;
  configResolved?: (config: Record<string, unknown>) => unknown;
  resolveId?: (
    source: string,
    importer?: string,
  ) => ResolveIdResult | Promise<ResolveIdResult>;
  load?: (id: string) => CodeResult | Promise<CodeResult>;
  transform?: (
    code: string,
    id: string,
  ) => CodeResult | Promise<CodeResult>;
  configureServer?: unknown;
  transformIndexHtml?: unknown;
  generateBundle?: unknown;
  renderChunk?: unknown;
  handleHotUpdate?: unknown;
}

const UNSUPPORTED_VITE_HOOKS = [
  "configureServer",
  "transformIndexHtml",
  "generateBundle",
  "renderChunk",
  "handleHotUpdate",
] as const;

function loaderFromPath(filePath: string): Loader {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".tsx") return "tsx";
  if (ext === ".ts" || ext === ".mts") return "ts";
  if (ext === ".jsx") return "jsx";
  if (ext === ".css") return "css";
  if (ext === ".json") return "json";
  if (ext === ".jsonc") return "jsonc";
  return "js";
}

function isAbsoluteFsPath(p: string): boolean {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p);
}

function createSharedContext(tag: string) {
  const resolving = new Set<string>();
  return {
    async resolve(source: string, importer?: string, _opts?: { skipSelf?: boolean }) {
      const key = `${importer ?? ""}::${source}`;
      if (resolving.has(key)) return null;
      resolving.add(key);
      try {
        const baseDir = importer ? dirname(importer) : process.cwd();
        const id = Bun.resolveSync(source, baseDir);
        return { id };
      } catch {
        return null;
      } finally {
        resolving.delete(key);
      }
    },
    async parse(code: string, id = "module.ts") {
      const { parseSync } = await import("oxc-parser");
      return parseSync(id, code).program;
    },
    warn(msg: string) {
      console.warn(`[extkit/${tag}] ${msg}`);
    },
    addWatchFile(_id: string) {},
    error(msg: string): never {
      throw new Error(`[extkit/${tag}] ${msg}`);
    },
  };
}

/**
 * Adapts one or more Vite/Rollup plugins (`resolveId`, `load`, chained `transform`)
 * into a single `BunPlugin`. Warns on Vite-only hooks that `Bun.build()` cannot run.
 */
export function fromVitePlugin(input: ViteLikePlugin | ViteLikePlugin[]): BunPlugin {
  const rawPlugins = Array.isArray(input) ? input : [input];
  const order = (p: ViteLikePlugin) => (p.enforce === "pre" ? 0 : p.enforce === "post" ? 2 : 1);
  const plugins = [...rawPlugins].sort((a, b) => order(a) - order(b));

  for (const p of plugins) {
    for (const hook of UNSUPPORTED_VITE_HOOKS) {
      if (p[hook]) {
        console.warn(
          `[extkit/fromVitePlugin] "${p.name ?? "anonymous"}" defines unsupported Vite hook \`${hook}\`; it will be skipped.`,
        );
      }
    }
  }

  const context = createSharedContext("fromVitePlugin");
  const virtualNullIds = new Map<string, string>();

  return {
    name: `extkit-vite-compat(${plugins.map((p) => p.name ?? "anon").join(",")})`,
    setup(builder) {
      const resolvedConfig: Record<string, unknown> = {
        mode: "production",
        command: "build",
        root: process.cwd(),
        build: { outDir: "dist" },
        resolve: { alias: {} },
        define: {},
        plugins,
      };
      for (const p of plugins) {
        if (typeof p.config === "function") {
          const partial = p.config(resolvedConfig, { mode: "production", command: "build" });
          if (partial && typeof partial === "object" && !("then" in partial)) {
            Object.assign(resolvedConfig, partial);
          }
        }
      }
      for (const p of plugins) {
        if (typeof p.configResolved === "function") {
          p.configResolved(resolvedConfig);
        }
      }

      if (plugins.some((p) => typeof p.resolveId === "function")) {
        builder.onResolve({ filter: /.*/ }, async (args) => {
          for (const p of plugins) {
            if (!p.resolveId) continue;
            const res = await p.resolveId.call(context, args.path, args.importer);
            if (!res) continue;
            const resolvedId = typeof res === "string" ? res : res.id;
            if (!resolvedId) continue;
            const external = typeof res === "object" ? res.external : undefined;
            if (external) return { path: resolvedId, external: true };
            if (!isAbsoluteFsPath(resolvedId)) {
              if (resolvedId.startsWith("\0")) {
                const safeId = `__extkit_null_${resolvedId.slice(1)}`;
                virtualNullIds.set(safeId, resolvedId);
                return { path: safeId, namespace: "vite-virtual" };
              }
              return { path: resolvedId, namespace: "vite-virtual" };
            }
            return { path: resolvedId };
          }
          return undefined;
        });
      }

      if (plugins.some((p) => typeof p.load === "function" || typeof p.transform === "function")) {
        const handleLoad = async (args: { path: string; namespace?: string }) => {
          const originalId = virtualNullIds.get(args.path) ?? args.path;
          const normPath = originalId.replaceAll("\\", "/");
          if (args.namespace !== "vite-virtual" && normPath.includes("/node_modules/")) {
            return undefined;
          }

          let loadedCode: string | undefined;

          for (const p of plugins) {
            if (!p.load) continue;
            const loadRes: unknown = await p.load.call(context, originalId);
            if (!loadRes) continue;
            loadedCode = typeof loadRes === "string" ? loadRes : (loadRes as { code: string }).code;
            break;
          }

          let currentCode: string;
          if (loadedCode !== undefined) {
            currentCode = loadedCode;
          } else {
            const file = Bun.file(args.path);
            if (!(await file.exists())) return undefined;
            currentCode = await file.text();
          }

          for (const p of plugins) {
            if (!p.transform) continue;
            const transformRes: unknown = await p.transform.call(context, currentCode, args.path);
            if (!transformRes) continue;
            currentCode =
              typeof transformRes === "string"
                ? transformRes
                : (transformRes as { code: string }).code;
          }

          return {
            contents: currentCode,
            loader: loaderFromPath(args.path),
          };
        };

        builder.onLoad({ filter: /.*/, namespace: "vite-virtual" }, handleLoad);
        builder.onLoad({ filter: /\.(ts|tsx|js|jsx|mjs|mts|jsonc|css|svg|txt)$/ }, handleLoad);
      }
    },
  };
}

export interface UnpluginContextMeta {
  framework: "bun";
  version?: string | undefined;
  watchMode?: boolean;
}

export interface UnpluginLikeOptions {
  name: string;
  enforce?: "pre" | "post";
  buildStart?: () => void | Promise<void>;
  buildEnd?: () => void | Promise<void>;
  writeBundle?: () => void | Promise<void>;
  resolveId?: (
    id: string,
    importer?: string,
  ) => ResolveIdResult | Promise<ResolveIdResult>;
  loadInclude?: (id: string) => boolean | null | undefined;
  load?: (id: string) => CodeResult | Promise<CodeResult>;
  transformInclude?: (id: string) => boolean | null | undefined;
  transform?: (
    code: string,
    id: string,
  ) => CodeResult | Promise<CodeResult>;
  bun?: unknown;
  vite?: unknown;
  rollup?: unknown;
  webpack?: unknown;
  esbuild?: unknown;
  rspack?: unknown;
  farm?: unknown;
  rolldown?: unknown;
}

export type UnpluginLikeFactory<T = unknown> = (
  options: T,
  meta: UnpluginContextMeta,
) => UnpluginLikeOptions | UnpluginLikeOptions[];

export type UnpluginInput<T = unknown> =
  | UnpluginLikeOptions
  | UnpluginLikeFactory<T>
  | { raw: UnpluginLikeFactory<T>; bun?: (options?: T) => BunPlugin }
  | { bun: (options?: T) => BunPlugin };

const UNSUPPORTED_UNPLUGIN_FRAMEWORKS = [
  "vite",
  "rollup",
  "webpack",
  "esbuild",
  "rspack",
  "farm",
  "rolldown",
] as const;

function normalizeUnpluginInputs<T>(
  input: UnpluginInput<T> | UnpluginInput<T>[],
  options: T,
): { plugins: UnpluginLikeOptions[]; nativeBunPlugins: BunPlugin[] } {
  const items = Array.isArray(input) ? input : [input];
  const meta: UnpluginContextMeta = {
    framework: "bun",
    version: typeof Bun !== "undefined" ? Bun.version : undefined,
  };
  const plugins: UnpluginLikeOptions[] = [];
  const nativeBunPlugins: BunPlugin[] = [];

  for (const item of items) {
    if (typeof item === "function") {
      const res = item(options, meta);
      plugins.push(...(Array.isArray(res) ? res : [res]));
    } else if (item && typeof item === "object" && "raw" in item && typeof item.raw === "function") {
      const res = item.raw(options, meta);
      plugins.push(...(Array.isArray(res) ? res : [res]));
    } else if (item && typeof item === "object" && "bun" in item && typeof item.bun === "function") {
      nativeBunPlugins.push(item.bun(options));
    } else {
      plugins.push(item as UnpluginLikeOptions);
    }
  }

  return { plugins, nativeBunPlugins };
}

/**
 * Adapts `unplugin` plugins (raw `UnpluginOptions`, `UnpluginFactory`, or `createUnplugin()`
 * instances) into a `BunPlugin`, fast-pathing `loadInclude` / `transformInclude` before reading files.
 */
export function fromUnplugin<T = undefined>(
  input: UnpluginInput<T> | UnpluginInput<T>[],
  options?: T,
): BunPlugin {
  const { plugins: rawPlugins, nativeBunPlugins } = normalizeUnpluginInputs(input, options as T);

  // If only a single native `.bun` unplugin instance was passed, return it directly.
  if (rawPlugins.length === 0 && nativeBunPlugins.length === 1) {
    return nativeBunPlugins[0]!;
  }

  const order = (p: UnpluginLikeOptions) => (p.enforce === "pre" ? 0 : p.enforce === "post" ? 2 : 1);
  const plugins = [...rawPlugins].sort((a, b) => order(a) - order(b));

  for (const p of plugins) {
    for (const fw of UNSUPPORTED_UNPLUGIN_FRAMEWORKS) {
      if (p[fw]) {
        console.warn(
          `[extkit/fromUnplugin] "${p.name ?? "anonymous"}" defines \`${fw}\`-specific hooks; they will be skipped in Bun.build().`,
        );
      }
    }
  }

  const context = createSharedContext("fromUnplugin");

  return {
    name: `extkit-unplugin(${plugins.map((p) => p.name ?? "anon").concat(nativeBunPlugins.map((p) => p.name)).join(",")})`,
    async setup(builder) {
      for (const np of nativeBunPlugins) {
        await np.setup(builder);
      }

      if (plugins.some((p) => typeof p.buildStart === "function")) {
        builder.onStart(async () => {
          for (const p of plugins) {
            if (typeof p.buildStart === "function") {
              await p.buildStart.call(context);
            }
          }
        });
      }

      if (plugins.some((p) => typeof p.buildEnd === "function" || typeof p.writeBundle === "function")) {
        builder.onEnd(async () => {
          for (const p of plugins) {
            if (typeof p.buildEnd === "function") {
              await p.buildEnd.call(context);
            }
            if (typeof p.writeBundle === "function") {
              await p.writeBundle.call(context);
            }
          }
        });
      }

      if (plugins.some((p) => typeof p.resolveId === "function")) {
        builder.onResolve({ filter: /.*/ }, async (args) => {
          for (const p of plugins) {
            if (!p.resolveId) continue;
            const res = await p.resolveId.call(context, args.path, args.importer);
            if (!res) continue;
            const resolvedId = typeof res === "string" ? res : res.id;
            if (!resolvedId) continue;
            const external = typeof res === "object" ? res.external : undefined;
            if (external) return { path: resolvedId, external: true };
            if (!isAbsoluteFsPath(resolvedId)) {
              return { path: resolvedId, namespace: "unplugin-virtual" };
            }
            return { path: resolvedId };
          }
          return undefined;
        });
      }

      if (plugins.some((p) => typeof p.load === "function" || typeof p.transform === "function")) {
        const handleLoad = async (args: { path: string; namespace?: string }) => {
          const normPath = args.path.replaceAll("\\", "/");
          if (args.namespace !== "unplugin-virtual" && normPath.includes("/node_modules/")) {
            return undefined;
          }

          // Fast-path: check include filters before any JS file read so unmatched files stay on Bun's Zig loader.
          const canLoad = plugins.some(
            (p) => typeof p.load === "function" && (!p.loadInclude || p.loadInclude(args.path)),
          );
          const canTransform = plugins.some(
            (p) =>
              typeof p.transform === "function" &&
              (!p.transformInclude || p.transformInclude(args.path)),
          );
          if (!canLoad && !canTransform) {
            return undefined;
          }

          let loadedCode: string | undefined;
          for (const p of plugins) {
            if (typeof p.load !== "function") continue;
            if (p.loadInclude && !p.loadInclude(args.path)) continue;
            const loadRes: unknown = await p.load.call(context, args.path);
            if (!loadRes) continue;
            loadedCode = typeof loadRes === "string" ? loadRes : (loadRes as { code: string }).code;
            break;
          }

          let currentCode: string;
          if (loadedCode !== undefined) {
            currentCode = loadedCode;
          } else {
            const file = Bun.file(args.path);
            if (!(await file.exists())) return undefined;
            currentCode = await file.text();
          }

          for (const p of plugins) {
            if (typeof p.transform !== "function") continue;
            if (p.transformInclude && !p.transformInclude(args.path)) continue;
            const transformRes: unknown = await p.transform.call(context, currentCode, args.path);
            if (!transformRes) continue;
            currentCode =
              typeof transformRes === "string"
                ? transformRes
                : (transformRes as { code: string }).code;
          }

          return {
            contents: currentCode,
            loader: loaderFromPath(args.path),
          };
        };

        builder.onLoad({ filter: /.*/, namespace: "unplugin-virtual" }, handleLoad);
        builder.onLoad({ filter: /\.(ts|tsx|js|jsx|mjs|mts|jsonc|css|svg|txt)$/ }, handleLoad);
      }
    },
  };
}

/**
 * Adapts one or more Rollup plugins (`resolveId`, `load`, `transform`, `enforce`) to `Bun.build()`.
 */
export function fromRollupPlugin(input: ViteLikePlugin | ViteLikePlugin[]): BunPlugin {
  const adapted = fromVitePlugin(input);
  return {
    ...adapted,
    name: adapted.name.replace("extkit-vite-compat", "extkit-rollup-compat"),
  };
}

/**
 * Adapts one or more Rolldown plugins (`resolveId`, `load`, `transform`, `enforce`) to `Bun.build()`.
 */
export function fromRolldownPlugin(input: ViteLikePlugin | ViteLikePlugin[]): BunPlugin {
  const adapted = fromVitePlugin(input);
  return {
    ...adapted,
    name: adapted.name.replace("extkit-vite-compat", "extkit-rolldown-compat"),
  };
}

export interface EsbuildLikePlugin {
  name: string;
  setup: (build: {
    initialOptions: Record<string, unknown>;
    onResolve: (
      options: { filter: RegExp; namespace?: string },
      callback: (args: {
        path: string;
        importer: string;
        namespace: string;
        resolveDir: string;
        kind: string;
      }) => unknown | Promise<unknown>,
    ) => void;
    onLoad: (
      options: { filter: RegExp; namespace?: string },
      callback: (args: { path: string; namespace: string }) => unknown | Promise<unknown>,
    ) => void;
    onStart?: (callback: () => unknown | Promise<unknown>) => void;
    onEnd?: (callback: () => unknown | Promise<unknown>) => void;
  }) => void | Promise<void>;
}

/**
 * Adapts an esbuild-compatible plugin (`{ name, setup(build) }`) to `Bun.build()`.
 */
export function fromEsbuildPlugin(plugin: EsbuildLikePlugin): BunPlugin {
  return {
    name: `extkit-esbuild-compat:${plugin.name}`,
    async setup(builder) {
      await plugin.setup({
        initialOptions: {
          bundle: true,
          platform: "browser",
          format: "esm",
        },
        onResolve(options, callback) {
          builder.onResolve(options, async (args) => {
            const res = (await callback({
              path: args.path,
              importer: args.importer,
              namespace: args.namespace ?? "file",
              resolveDir: dirname(args.importer || process.cwd()),
              kind: args.kind ?? "import-statement",
            })) as { path?: string; namespace?: string; external?: boolean } | null | undefined;
            if (!res) return undefined;
            if (res.external) {
              return { path: res.path ?? args.path, external: true };
            }
            if (res.path) {
              return {
                path: res.path,
                ...(res.namespace ? { namespace: res.namespace } : {}),
              };
            }
            return undefined;
          });
        },
        onLoad(options, callback) {
          builder.onLoad(options, async (args) => {
            const res = (await callback({
              path: args.path,
              namespace: args.namespace ?? "file",
            })) as { contents?: string | Uint8Array; loader?: Loader } | null | undefined;
            if (!res || res.contents === undefined) return undefined;
            return {
              contents: res.contents,
              loader: res.loader ?? loaderFromPath(args.path),
            };
          });
        },
        onStart(callback) {
          void callback();
        },
        onEnd() {
          console.warn(`[extkit] esbuild plugin "${plugin.name}" uses onEnd() which is ignored in Bun.build().`);
        },
      });
    },
  };
}
