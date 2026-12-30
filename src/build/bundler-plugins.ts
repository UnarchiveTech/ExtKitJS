// Bun bundler plugins used by build/dev. Split out of prepare.ts; re-exported from there.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { resolveRuntimeModule } from "../util/runtime-resolve";

/** The module `#imports` resolves to: the runtime helpers, re-exported from the client entry. */
export function autoImportsSource(clientEntry: string): string {
  return `export {
  defineBackground,
  defineContentScript,
  defineUnlistedScript,
  injectScript,
  createContentScriptContext,
  createShadowRootUi,
  registerRuntimeContentScript,
  defineAgentTool,
  getAgentTools,
  executeAgentTool,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
  defineNetRules,
  defineAppConfig,
  useAppConfig,
  ensureOffscreenDocument,
  registerUserScript,
  executeUserScript,
  openSidePanel,
  keepAlive,
  splitShadowRootCss,
  registerRpcService,
  createRpcClient,
  storage,
  browser,
  i18n,
} from ${JSON.stringify(clientEntry)};
`;
}

/**
 * BunPlugin resolving `#imports` virtual module to `extkit` runtime exports.
 */
export function createAutoImportsPlugin(): BunPlugin {
  const clientEntry = resolveRuntimeModule("client");
  const storageEntry = resolveRuntimeModule("storage");
  const reactEntry = resolveRuntimeModule("react");
  const analyticsEntry = resolveRuntimeModule("analytics");
  return {
    name: "extkit-auto-imports",
    setup(builder) {
      builder.onResolve({ filter: /^#imports$/ }, () => ({
        path: "extkit-virtual-imports",
        namespace: "extkit-virtual",
      }));

      builder.onResolve({ filter: /^#analytics$/ }, () => ({
        path: analyticsEntry,
      }));

      builder.onResolve({ filter: /^#i18n$/ }, () => ({
        path: "extkit-virtual-i18n",
        namespace: "extkit-virtual",
      }));

      builder.onResolve({ filter: /^(?:extkit|extkitjs)\/(client|storage|react|analytics)$/ }, (args) => {
        try {
          if (args.importer) {
            return { path: Bun.resolveSync(args.path, dirname(args.importer)) };
          }
        } catch {
          // Standalone CLI execution without node_modules/extkit: resolve to bundled runtime module
        }
        const sub = args.path.slice(args.path.indexOf("/") + 1);
        const resolved =
          sub === "storage"
            ? storageEntry
            : sub === "react"
              ? reactEntry
              : sub === "analytics"
                ? analyticsEntry
                : clientEntry;
        return { path: resolved };
      });

      builder.onResolve(
        {
          filter:
            /^wxt\/(browser|storage|client|sandbox|utils\/(?:define-background|define-content-script|define-unlisted-script|inject-script|content-script-context|shadow-root-ui|integrated-ui|iframe-ui|match-patterns|define-wxt-plugin|define-app-config|app-config|content-script-ui\/[\w-]+|storage))$/,
        },
        (args) => ({
          path: args.path,
          namespace: "extkit-wxt-utils",
        }),
      );

      builder.onLoad({ filter: /.*/, namespace: "extkit-wxt-utils" }, (args) => {
        const quoted = JSON.stringify(clientEntry);
        if (args.path === "wxt/browser") {
          return { contents: `export { browser, browser as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/storage" || args.path === "wxt/utils/storage") {
          return { contents: `export { storage, storage as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-background") {
          return { contents: `export { defineBackground, defineBackground as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-content-script") {
          return { contents: `export { defineContentScript, defineContentScript as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-unlisted-script") {
          return { contents: `export { defineUnlistedScript, defineUnlistedScript as default } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/inject-script") {
          return { contents: `export { injectScript } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/content-script-context") {
          return { contents: `export { createContentScriptContext as ContentScriptContext } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/shadow-root-ui") {
          return { contents: `export { createShadowRootUi } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/integrated-ui") {
          return { contents: `export { createIntegratedUi } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/iframe-ui") {
          return { contents: `export { createIframeUi } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/match-patterns") {
          return { contents: `export { MatchPattern } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-app-config" || args.path === "wxt/utils/app-config") {
          return { contents: `export { defineAppConfig, useAppConfig } from ${quoted};`, loader: "ts" };
        }
        if (args.path === "wxt/utils/define-wxt-plugin") {
          return { contents: `export { defineWxtPlugin } from ${quoted};`, loader: "ts" };
        }
        return {
          contents: `export { defineBackground, defineContentScript, defineUnlistedScript, injectScript, createShadowRootUi, createIntegratedUi, createIframeUi, MatchPattern, defineWxtPlugin, getEntrypoint } from ${quoted};`,
          loader: "ts",
        };
      });

      builder.onLoad({ filter: /^extkit-virtual-imports$/, namespace: "extkit-virtual" }, () => ({
        contents: autoImportsSource(clientEntry),
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-virtual-i18n$/, namespace: "extkit-virtual" }, () => ({
        contents: `export { i18n } from ${JSON.stringify(clientEntry)};\n`,
        loader: "ts",
      }));
    },
  };
}

/**
 * Built-in `.jsonc` loader powered by `Bun.JSONC.parse()` (no `jsonc-parser` dep needed).
 */
export function createJsoncPlugin(): BunPlugin {
  const cache = new Map<string, { contents: string; loader: "json" }>();
  return {
    name: "extkit-jsonc",
    setup(builder) {
      builder.onLoad({ filter: /\.jsonc$/ }, async (args) => {
        const hit = cache.get(args.path);
        if (hit) return hit;
        const parsed = Bun.JSONC.parse(await Bun.file(args.path).text());
        const out = {
          contents: JSON.stringify(parsed),
          loader: "json" as const,
        };
        cache.set(args.path, out);
        return out;
      });
    },
  };
}

/**
 * BunPlugin resolving configured path aliases (`alias: { "@": "src", ... }`).
 */
export function createAliasPlugin(alias: Record<string, string>): BunPlugin {
  const entries = Object.entries(alias).sort((a, b) => b[0].length - a[0].length);
  return {
    name: "extkit-alias",
    setup(builder) {
      if (entries.length === 0) return;
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.path.includes("?")) return undefined;
        for (const [key, target] of entries) {
          if (args.path === key) {
            try {
              return { path: Bun.resolveSync(target, process.cwd()) };
            } catch {
              return { path: target };
            }
          }
          if (args.path.startsWith(`${key}/`) || (key === "~" && args.path.startsWith("~") && !args.path.startsWith("~~"))) {
            const rest = args.path.startsWith(`${key}/`) ? args.path.slice(key.length + 1) : args.path.slice(1);
            const sub = join(target, rest);
            const srcFallback = join(target, "src", rest);
            try {
              return { path: Bun.resolveSync(sub, process.cwd()) };
            } catch {
              try {
                return { path: Bun.resolveSync(srcFallback, process.cwd()) };
              } catch {
                return { path: existsSync(sub) || !existsSync(srcFallback) ? sub : srcFallback };
              }
            }
          }
        }
        return undefined;
      });
    },
  };
}

/**
 * Marks HTML `<script src="./foo.js">` / `<img src="/logo.png">` and CSS `url("/fonts/x.woff2")` /
 * `@import url("/fonts/x.css")` asset refs that exist in `public/` as external.
 */
export function createPublicPassthroughPlugin(publicDirs: string[]): BunPlugin {
  return {
    name: "extkit-public-passthrough",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer) return undefined;
        const isHtmlImporter = /\.(html?)$/i.test(args.importer);
        const isCssImporter = /\.(css|scss|sass|less|pcss)$/i.test(args.importer);
        if (args.path.startsWith("./")) {
          const localCandidate = resolve(dirname(args.importer), args.path);
          if (existsSync(localCandidate)) return undefined;
          const rel = args.path.slice(2);
          const relNoQuery = rel.split(/[?#]/, 1)[0] ?? rel;
          for (const pub of publicDirs) {
            if (existsSync(join(pub, relNoQuery))) return { path: `/${rel}`, external: true };
          }
        } else if ((isHtmlImporter || isCssImporter) && !args.path.startsWith(".") && !args.path.startsWith("//") && !existsSync(args.path)) {
          const normPath = args.path.replaceAll("\\", "/");
          const normCwd = process.cwd().replaceAll("\\", "/").replace(/\/$/, "");
          for (const pub of publicDirs) {
            const normPubParent = dirname(pub).replaceAll("\\", "/").replace(/\/$/, "");
            let rel = normPath;
            if (rel.startsWith(`${normCwd}/`)) rel = rel.slice(normCwd.length + 1);
            else if (rel.startsWith(`${normPubParent}/`)) rel = rel.slice(normPubParent.length + 1);
            rel = rel.replace(/^([a-zA-Z]:)?\//, "");
            const relNoQuery = rel.split(/[?#]/, 1)[0] ?? rel;
            const base = relNoQuery.split("/").pop() ?? relNoQuery;
            if (relNoQuery && existsSync(join(pub, relNoQuery))) return { path: `/${rel}`, external: true };
            if (isHtmlImporter && base && existsSync(join(pub, base))) return { path: `/${base}`, external: true };
          }
        }
        return undefined;
      });
    },
  };
}

/**
 * Fallback resolver for bare package imports / CSS `url(@scope/pkg/...)` from monorepo
 * workspace files (`packages/*`) whose dependencies live in `rootDir/node_modules`.
 */
export function createMonorepoPackageFallbackPlugin(rootDir: string): BunPlugin {
  return {
    name: "extkit-monorepo-pkg-fallback",
    setup(builder) {
      builder.onResolve({ filter: /^[^./\\]|^\.\/@/ }, (args) => {
        if (args.path === "#imports" || args.path === "#i18n" || args.path.startsWith("virtual:") || args.path.includes(":")) {
          return undefined;
        }
        const pkgSpecifier = args.path.startsWith("./") ? args.path.slice(2) : args.path;
        if (args.path.startsWith("./") && args.importer && existsSync(resolve(dirname(args.importer), args.path))) {
          return undefined;
        }
        try {
          if (args.importer && !args.path.startsWith("./")) {
            Bun.resolveSync(pkgSpecifier, dirname(args.importer));
            // Resolvable from importer: let Bun.build's native `target: "browser"` resolver handle it
            return undefined;
          }
        } catch {
          // fall through to rootDir
        }
        try {
          const r = Bun.resolveSync(pkgSpecifier, rootDir);
          return r.includes("/") || r.includes("\\") ? { path: r } : undefined;
        } catch {
          return undefined;
        }
      });
    },
  };
}

function resolveQueryTarget(
  clean: string,
  importer: string,
  rootDir?: string,
  alias?: Record<string, string>,
): string {
  if (alias) {
    const entries = Object.entries(alias).sort((a, b) => b[0].length - a[0].length);
    for (const [key, target] of entries) {
      if (clean === key || clean.startsWith(`${key}/`) || (key === "~" && clean.startsWith("~") && !clean.startsWith("~~"))) {
        const rest = clean === key ? "" : clean.startsWith(`${key}/`) ? clean.slice(key.length + 1) : clean.slice(1);
        const sub = rest ? join(target, rest) : target;
        const srcFallback = rest ? join(target, "src", rest) : target;
        try {
          return Bun.resolveSync(sub, dirname(importer));
        } catch {
          try {
            return Bun.resolveSync(srcFallback, dirname(importer));
          } catch {
            return existsSync(sub) || !existsSync(srcFallback) ? sub : srcFallback;
          }
        }
      }
    }
  }
  if (clean.startsWith(".") || clean.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(clean)) {
    try {
      return Bun.resolveSync(clean, dirname(importer));
    } catch {
      return resolve(dirname(importer), clean);
    }
  }
  try {
    return Bun.resolveSync(clean, dirname(importer));
  } catch {
    const start = rootDir ?? dirname(importer);
    try {
      return Bun.resolveSync(clean, start);
    } catch {
      let cur = resolve(start);
      for (let i = 0; i < 6; i++) {
        const cand = join(cur, "node_modules", clean);
        if (existsSync(cand)) return cand;
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      return resolve(dirname(importer), clean);
    }
  }
}

const BINARY_MIME: Record<string, string> = {
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

const EXT_FILE_RE =
  /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|ogg|pdf)$/i;
const EXT_ASSET_RE =
  /(\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|wasm|mp3|mp4|webm|ogg|pdf)|\?(?:url|no-inline))$/i;
const EXT_URL_SUFFIX = "?ext-url";
const EXT_FILE_SUFFIX = "?ext-file";
const EXT_PUBLIC_NS = "extkit-public-url";

function findPublicAssetRel(cleanPath: string, rootDir?: string): string | undefined {
  if (!rootDir || !cleanPath.startsWith("/") || cleanPath.startsWith("//")) return undefined;
  const rel = cleanPath.slice(1);
  if (!rel) return undefined;
  for (const dir of [join(rootDir, "public"), join(rootDir, "src", "public"), join(rootDir, "assets")]) {
    if (existsSync(join(dir, rel))) return rel;
  }
  return undefined;
}

/**
 * Wraps static asset & `?url` imports in `with { type: "file" }` + `runtime.getURL(...)`
 * so `publicPath: "/"` resolves cleanly across content scripts, chunks, and service workers
 * without fragile post-build string rewriting. Also resolves root-absolute `/x.png`
 * public assets and `url:` / `data-url:` specifiers.
 */
export function createExtensionAssetsPlugin(
  rootDir?: string,
  usedPublicAssets?: Set<string>,
): BunPlugin {
  return {
    name: "extkit-extension-assets",
    setup(builder) {
      builder.onResolve({ filter: /^(data-url|url):/ }, (args) => {
        const prefix = args.path.startsWith("data-url:") ? "data-url:" : "url:";
        const rawSpec = args.path.slice(prefix.length);
        const pubRel = findPublicAssetRel(rawSpec, rootDir);
        if (pubRel) {
          usedPublicAssets?.add(pubRel);
          return { namespace: EXT_PUBLIC_NS, path: pubRel };
        }
        const resolved = resolveQueryTarget(rawSpec, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "ext-url", path: resolved + EXT_URL_SUFFIX };
      });

      builder.onResolve({ filter: EXT_ASSET_RE }, (args) => {
        if (
          args.importer.endsWith(".css") ||
          args.importer.endsWith(EXT_URL_SUFFIX) ||
          args.path.endsWith("?inline") ||
          args.path.endsWith("?raw") ||
          args.path.endsWith("?worker") ||
          args.path.endsWith("?script") ||
          args.path.endsWith("?script&module")
        ) {
          return undefined;
        }
        const clean = args.path.replace(/\?(?:url|no-inline)$/, "");
        const pubRel = findPublicAssetRel(clean, rootDir);
        if (pubRel) {
          usedPublicAssets?.add(pubRel);
          return { namespace: EXT_PUBLIC_NS, path: pubRel };
        }
        const resolved = resolveQueryTarget(clean, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "ext-url", path: resolved + EXT_URL_SUFFIX };
      });

      builder.onLoad({ filter: /.*/, namespace: EXT_PUBLIC_NS }, (args) => ({
        loader: "js",
        contents: `export default (globalThis.browser ?? globalThis.chrome).runtime.getURL(${JSON.stringify(args.path)});\n`,
      }));

      builder.onResolve({ filter: /\?ext-file$/ }, (args) => {
        return { namespace: "ext-file", path: args.path.slice(0, -EXT_FILE_SUFFIX.length) };
      });

      builder.onLoad({ filter: /.*/, namespace: "ext-file" }, async (args) => {
        const bytes = await Bun.file(args.path).bytes();
        return { contents: bytes, loader: "file" };
      });

      builder.onLoad({ filter: /\?ext-url$/, namespace: "ext-url" }, (args) => {
        const realPath = args.path.slice(0, -EXT_URL_SUFFIX.length);
        // Bun's `with { type: "file" }` handles binary/asset extensions directly;
        // non-file-loader extensions (e.g. `.txt?url`) route through `ext-file` (`loader: "file"`).
        const importExpr = EXT_FILE_RE.test(realPath)
          ? `${JSON.stringify(realPath)} with { type: "file" }`
          : JSON.stringify(realPath + EXT_FILE_SUFFIX);
        return {
          loader: "js",
          contents: `import p from ${importExpr};
export default (globalThis.browser ?? globalThis.chrome).runtime.getURL(p.startsWith("/") ? p.slice(1) : p);
`,
        };
      });
    },
  };
}

/**
 * Inlines static assets, `?url`, `url:`, and `data-url:` imports as `data:` URIs in `world: "MAIN"`
 * content scripts, where `chrome.runtime.getURL` is unavailable.
 */
export function createMainWorldAssetsPlugin(rootDir?: string): BunPlugin {
  const resolvePublicAbs = (clean: string): string | undefined => {
    const rel = findPublicAssetRel(clean, rootDir);
    if (!rel || !rootDir) return undefined;
    for (const dir of [join(rootDir, "public"), join(rootDir, "src", "public"), join(rootDir, "assets")]) {
      const candidate = join(dir, rel);
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  };
  return {
    name: "extkit-main-world-assets",
    setup(builder) {
      builder.onResolve({ filter: /^(data-url|url):/ }, (args) => {
        const prefix = args.path.startsWith("data-url:") ? "data-url:" : "url:";
        const rawSpec = args.path.slice(prefix.length);
        const pubAbs = resolvePublicAbs(rawSpec);
        if (pubAbs) return { namespace: "extkit-main-asset", path: pubAbs };
        const resolved = resolveQueryTarget(rawSpec, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "extkit-main-asset", path: resolved };
      });
      builder.onResolve({ filter: EXT_ASSET_RE }, (args) => {
        if (
          args.importer.endsWith(".css") ||
          args.path.endsWith("?inline") ||
          args.path.endsWith("?raw") ||
          args.path.endsWith("?worker") ||
          args.path.endsWith("?script") ||
          args.path.endsWith("?script&module")
        ) {
          return undefined;
        }
        const clean = args.path.replace(/\?url$/, "");
        const pubAbs = resolvePublicAbs(clean);
        if (pubAbs) return { namespace: "extkit-main-asset", path: pubAbs };
        const resolved = resolveQueryTarget(clean, args.importer, rootDir);
        if (!existsSync(resolved)) return undefined;
        return { namespace: "extkit-main-asset", path: resolved };
      });
      builder.onLoad({ filter: /.*/, namespace: "extkit-main-asset" }, async (args) => {
        const dot = args.path.lastIndexOf(".");
        const ext = dot !== -1 ? args.path.slice(dot).toLowerCase() : "";
        const mime = BINARY_MIME[ext] ?? "application/octet-stream";
        const bytes = await Bun.file(args.path).bytes();
        const b64 = Buffer.from(bytes).toString("base64");
        return {
          loader: "js",
          contents: `export default ${JSON.stringify(`data:${mime};base64,${b64}`)};`,
        };
      });
    },
  };
}

/**
 * Built-in `?inline`, `?raw`, `?url`, and `?worker` import modifier support for Vite-migrated extensions.
 * When `workerEntries` is provided, `?worker` emits extension-local `workers/*.js` URLs bundled by `build.ts`.
 */
export function createQueryImportsPlugin(
  workerEntries?: Map<string, string>,
  rootDir?: string,
  alias?: Record<string, string>,
  scriptEntries?: Map<string, { outName: string; isModule: boolean }>,
  /** Compiles a stylesheet imported with `?inline` (Vite runs those through PostCSS and Tailwind too). */
  transformCss?: (css: string, file: string) => Promise<string | null>,
): BunPlugin {
  const inlineCache = new Map<string, { contents: string; loader: "js" }>();
  return {
    name: "extkit-query-imports",
    setup(builder) {
      builder.onResolve({ filter: /\?(inline|raw)$/ }, (args) => {
        const isInline = args.path.endsWith("?inline");
        const clean = args.path.replace(/\?(inline|raw)$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: isInline ? "extkit-inline" : "extkit-raw" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-raw" }, async (args) => {
        const text = await Bun.file(args.path).text();
        return {
          contents: `export default ${JSON.stringify(text)};`,
          loader: "js",
        };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-inline" }, async (args) => {
        const cached = inlineCache.get(args.path);
        if (cached) return cached;
        const dot = args.path.lastIndexOf(".");
        const ext = dot !== -1 ? args.path.slice(dot).toLowerCase() : "";
        const mime = BINARY_MIME[ext];
        let out: { contents: string; loader: "js" };
        if (mime) {
          const bytes = await Bun.file(args.path).bytes();
          const b64 = Buffer.from(bytes).toString("base64");
          out = {
            contents: `export default ${JSON.stringify(`data:${mime};base64,${b64}`)};`,
            loader: "js",
          };
        } else {
          const raw = await Bun.file(args.path).text();
          const text = ext === ".css" && transformCss ? ((await transformCss(raw, args.path)) ?? raw) : raw;
          out = {
            contents: `export default ${JSON.stringify(text)};`,
            loader: "js",
          };
        }
        inlineCache.set(args.path, out);
        return out;
      });

      builder.onResolve({ filter: /\?(?:worker&url|url&worker)$/ }, (args) => {
        const clean = args.path.replace(/\?(?:worker&url|url&worker)$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: "extkit-worker-url" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-worker-url" }, async (args) => {
        if (workerEntries) {
          const base = args.path
            .replaceAll("\\", "/")
            .split("/")
            .pop()!
            .replace(/\.[^.]+$/, "");
          const outName = `${base}-${Bun.hash(args.path).toString(36)}.js`;
          workerEntries.set(args.path, outName);
          const relUrl = `workers/${outName}`;
          return {
            contents: `export default (globalThis.browser ?? globalThis.chrome).runtime.getURL(${JSON.stringify(relUrl)});\n`,
            loader: "js",
          };
        }
        const bytes = await Bun.file(args.path).bytes();
        return { contents: bytes, loader: "file" };
      });

      builder.onResolve({ filter: /\?(?:url|no-inline)$/ }, (args) => {
        const clean = args.path.replace(/\?(?:url|no-inline)$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: "extkit-url" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-url" }, async (args) => {
        const bytes = await Bun.file(args.path).bytes();
        return {
          contents: bytes,
          loader: "file",
        };
      });

      builder.onResolve({ filter: /\?script(?:&(?:module|iife))?$/ }, (args) => {
        const isModule = args.path.endsWith("&module");
        const clean = args.path.replace(/\?script(?:&(?:module|iife))?$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: isModule ? "extkit-script-module" : "extkit-script" };
      });

      const loadScriptQuery = (args: { path: string; namespace: string }) => {
        const base = args.path
          .replaceAll("\\", "/")
          .split("/")
          .pop()!
          .replace(/\.[^.]+$/, "");
        const outName = `${base}-${Bun.hash(args.path).toString(36)}.js`;
        const isModule = args.namespace === "extkit-script-module";
        scriptEntries?.set(args.path, { outName, isModule });
        const relPath = `content-scripts/${outName}`;
        return {
          contents: `export default ${JSON.stringify(relPath)};\n`,
          loader: "js" as const,
        };
      };
      builder.onLoad({ filter: /.*/, namespace: "extkit-script" }, loadScriptQuery);
      builder.onLoad({ filter: /.*/, namespace: "extkit-script-module" }, loadScriptQuery);

      builder.onResolve({ filter: /\?(?:worker(?:&inline)?|inline&worker)$/ }, (args) => {
        const isInlineWorker = args.path.includes("inline");
        const clean = args.path.replace(/\?(?:worker(?:&inline)?|inline&worker)$/, "");
        const resolved = resolveQueryTarget(clean, args.importer, rootDir, alias);
        return { path: resolved, namespace: isInlineWorker ? "extkit-worker-inline" : "extkit-worker" };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-worker-inline" }, async (args) => {
        const source = await Bun.file(args.path).text();
        const loader = args.path.endsWith(".ts") || args.path.endsWith(".mts") ? "ts" : "js";
        const code = new Bun.Transpiler({ loader }).transformSync(source);
        return {
          contents: `const BaseWorker = globalThis.Worker ?? class {};
export default class ExtkitInlineWorker extends BaseWorker {
  constructor(options) {
    const blob = new Blob([${JSON.stringify(code)}], { type: "application/javascript" });
    super(URL.createObjectURL(blob), options);
  }
}
`,
          loader: "js",
        };
      });

      builder.onLoad({ filter: /.*/, namespace: "extkit-worker" }, async (args) => {
        if (workerEntries) {
          const base = args.path
            .replaceAll("\\", "/")
            .split("/")
            .pop()!
            .replace(/\.[^.]+$/, "");
          const outName = `${base}-${Bun.hash(args.path).toString(36)}.js`;
          workerEntries.set(args.path, outName);
          const relUrl = `workers/${outName}`;
          return {
            contents: `const BaseWorker = globalThis.Worker ?? class {};
export default class ExtkitWorker extends BaseWorker {
  constructor(options) {
    const api = globalThis.browser ?? globalThis.chrome;
    super(api.runtime.getURL(${JSON.stringify(relUrl)}), options);
  }
}
`,
            loader: "js",
          };
        }

        const source = await Bun.file(args.path).text();
        const loader = args.path.endsWith(".ts") || args.path.endsWith(".mts") ? "ts" : "js";
        const workerCode =
          loader === "ts" ? new Bun.Transpiler({ loader: "ts" }).transformSync(source) : source;
        return {
          contents: `const BaseWorker = globalThis.Worker ?? class {};
export default class ExtkitWorker extends BaseWorker {
  constructor(options) {
    const blob = new Blob([${JSON.stringify(workerCode)}], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    super(url, options);
  }
}
`,
          loader: "js",
        };
      });
    },
  };
}

interface AstNode {
  type?: string;
  start?: number;
  end?: number;
  callee?: AstNode;
  name?: string;
  arguments?: AstNode[];
  properties?: AstNode[];
  key?: AstNode;
  value?: AstNode & { params?: unknown[] };
  computed?: boolean;
  kind?: string;
  [k: string]: unknown;
}

/**
 * The `defineContentScript` call sites in `text` whose `main` is a function that takes no parameters, so it cannot use
 * `ctx`. Returns the offsets of each callee identifier, or an empty list when the file does not parse.
 */
export async function contextFreeContentScriptCallees(filePath: string, text: string): Promise<Array<{ start: number; end: number }>> {
  if (!text.includes("defineContentScript")) return [];
  const found: Array<{ start: number; end: number }> = [];
  try {
    const { parseSync } = await import("oxc-parser");
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const n = node as AstNode;
      if (n.type === "CallExpression" && n.callee?.type === "Identifier" && n.callee.name === "defineContentScript") {
        const def = n.arguments?.[0];
        if (def?.type === "ObjectExpression") {
          const main = def.properties?.find(
            (p) => p.type === "Property" && !p.computed && (p.key?.name === "main" || (p.key as { value?: unknown } | undefined)?.value === "main"),
          );
          const fn = main?.value;
          const isFunction = fn?.type === "FunctionExpression" || fn?.type === "ArrowFunctionExpression";
          if (isFunction && Array.isArray(fn.params) && fn.params.length === 0 && n.callee.start !== undefined && n.callee.end !== undefined) {
            found.push({ start: n.callee.start, end: n.callee.end });
          }
        }
      }
      for (const val of Object.values(n)) if (val && typeof val === "object") walk(val);
    };
    walk(parseSync(filePath, text).program);
  } catch {
    return [];
  }
  return found;
}

/**
 * Content scripts whose `main()` takes no `ctx` call a variant of `defineContentScript` that does not build the
 * context, so the context helper is not bundled into them (about 2 KB per script). Only entrypoint files are touched.
 */
export function createContentScriptNoContextPlugin(entrypointsDir: string, polyfill: boolean): BunPlugin {
  // The loader is given real paths, and a temp or symlinked project folder has a different spelling (on macOS /var is /private/var).
  const dirs = [entrypointsDir, existsSync(entrypointsDir) ? realpathSync(entrypointsDir) : entrypointsDir].map((d) => `${d.replaceAll("\\", "/")}/`);
  return {
    name: "extkit-content-script-no-context",
    setup(builder) {
      // A module of its own, not an export of the runtime barrel: sharing the barrel with a script that does use `ctx`
      // can bring the context helper back into this script's bundle.
      builder.onResolve({ filter: /^virtual:extkit-content-script-no-context$/ }, () => ({
        path: "virtual:extkit-content-script-no-context",
        namespace: "extkit-no-context",
      }));
      builder.onLoad({ filter: /.*/, namespace: "extkit-no-context" }, () => ({
        contents: "export function defineContentScriptWithoutContext(def) { if (!(typeof process !== \"undefined\" && process.env && process.env.NODE_ENV === \"test\")) def.main(); return def; }\n",
        loader: "js",
      }));
      builder.onLoad({ filter: /\.(ts|js|mts|mjs)$/ }, async (args) => {
        const normalized = args.path.replaceAll("\\", "/");
        if (!dirs.some((d) => normalized.startsWith(d))) return undefined;
        const text = await Bun.file(args.path).text();
        const callees = await contextFreeContentScriptCallees(args.path, text);
        if (callees.length === 0) return undefined;
        let out = text;
        for (const { start, end } of [...callees].sort((a, b) => b.start - a.start)) {
          out = `${out.slice(0, start)}__extkitDefineContentScriptNoCtx${out.slice(end)}`;
        }
        const head =
          `import { defineContentScriptWithoutContext as __extkitDefineContentScriptNoCtx } from "virtual:extkit-content-script-no-context";\n` +
          (polyfill ? `import "virtual:extkit-polyfill";\n` : "");
        const loader = args.path.endsWith(".js") || args.path.endsWith(".mjs") ? "js" : "ts";
        return { contents: head + out, loader };
      });
    },
  };
}
