import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { resolveRuntimeModule } from "./runtime-resolve";
import type { DiscoveredEntrypoint, EntrypointKind } from "./types";

export interface PlasmoMigrationAction {
  kind: "create" | "copy" | "transform";
  from?: string;
  to: string;
  description: string;
}

export interface PlasmoMigrateResult {
  rootDir: string;
  dryRun: boolean;
  isPlasmo: boolean;
  actions: PlasmoMigrationAction[];
  warnings: string[];
}

function readPackageJsonSync(rootDir: string): Record<string, any> | undefined {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, any>;
  } catch {
    return undefined;
  }
}

/**
 * Returns true if `rootDir` is a Plasmo extension project (`"plasmo"` in deps/devDeps).
 */
export function isPlasmoProject(rootDir: string): boolean {
  const pkg = readPackageJsonSync(rootDir);
  if (!pkg) return false;
  return Boolean(pkg.dependencies?.plasmo || pkg.devDependencies?.plasmo);
}

/**
 * Loads `.env`, `.env.local`, `.env.production` from `rootDir`, with `process.env` taking precedence.
 */
export function loadPlasmoEnvMap(rootDir: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const envFile of [".env", ".env.local", ".env.production"]) {
    const p = join(rootDir, envFile);
    if (!existsSync(p)) continue;
    try {
      const lines = readFileSync(p, "utf8").split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        map[key] = val;
      }
    } catch {}
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) map[k] = v;
  }
  return map;
}

function interpolateManifestEnv(value: unknown, envMap: Record<string, string>): unknown {
  if (typeof value === "string") {
    let missing = false;
    const out = value.replace(/\$([A-Z0-9_]+)/g, (_m, varName: string) => {
      if (envMap[varName] === undefined) {
        missing = true;
        return "";
      }
      return envMap[varName]!;
    });
    return missing ? undefined : out;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => interpolateManifestEnv(item, envMap))
      .filter((item) => item !== undefined);
  }
  if (value && typeof value === "object") {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const next = interpolateManifestEnv(v, envMap);
      if (next !== undefined) res[k] = next;
    }
    return res;
  }
  return value;
}

/**
 * Reads Plasmo `package.json` `"manifest"` overrides plus basic metadata,
 * interpolating `$ENV_VAR` placeholders (omitting keys whose env var is unset).
 */
export function readPlasmoPackageManifest(rootDir: string): Record<string, unknown> {
  const pkg = readPackageJsonSync(rootDir);
  if (!pkg) return {};
  const envMap = loadPlasmoEnvMap(rootDir);
  const rawManifest =
    pkg.manifest && typeof pkg.manifest === "object" ? { ...pkg.manifest } : {};
  const m = (interpolateManifestEnv(rawManifest, envMap) ?? {}) as Record<string, unknown>;
  if (!m.name && (pkg.displayName || pkg.name)) m.name = pkg.displayName ?? pkg.name;
  if (!m.version && pkg.version) m.version = pkg.version;
  if (!m.description && pkg.description) m.description = pkg.description;
  return m;
}

/**
 * Collects `PLASMO_PUBLIC_*` environment variables (from `<rootDir>/.env*` + `process.env`)
 * as `Bun.build` define entries.
 */
export function collectPlasmoEnvDefines(rootDir?: string): Record<string, string> {
  const envMap = rootDir ? loadPlasmoEnvMap(rootDir) : process.env;
  const defines: Record<string, string> = {};
  for (const [key, val] of Object.entries(envMap)) {
    if (!key.startsWith("PLASMO_PUBLIC_") || val === undefined) continue;
    const serialized = JSON.stringify(val);
    defines[`process.env.${key}`] = serialized;
    defines[`import.meta.env.${key}`] = serialized;
  }
  return defines;
}

async function extractPlasmoContentConfig(filePath: string): Promise<Partial<DiscoveredEntrypoint>> {
  const code = readFileSync(filePath, "utf8");
  try {
    const { parseSync } = await import("oxc-parser");
    const parsed = parseSync(filePath, code);
    const meta: Partial<DiscoveredEntrypoint> = {};
    for (const stmt of parsed.program.body as any[]) {
      if (stmt.type !== "ExportNamedDeclaration" || stmt.declaration?.type !== "VariableDeclaration") {
        continue;
      }
      for (const decl of stmt.declaration.declarations ?? []) {
        if (decl.id?.name !== "config" || decl.init?.type !== "ObjectExpression") continue;
        for (const prop of decl.init.properties ?? []) {
          if (prop.type !== "Property" || prop.key?.type !== "Identifier") continue;
          const k = prop.key.name as string;
          if (k === "matches" && prop.value?.type === "ArrayExpression") {
            meta.matches = prop.value.elements
              .filter((e: any) => e?.type === "Literal" && typeof e.value === "string")
              .map((e: any) => e.value);
          } else if (k === "exclude_matches" && prop.value?.type === "ArrayExpression") {
            meta.excludeMatches = prop.value.elements
              .filter((e: any) => e?.type === "Literal" && typeof e.value === "string")
              .map((e: any) => e.value);
          } else if (k === "run_at" && prop.value?.type === "Literal") {
            meta.runAt = prop.value.value;
          } else if (k === "all_frames" && prop.value?.type === "Literal") {
            meta.allFrames = Boolean(prop.value.value);
          } else if (k === "world" && prop.value?.type === "Literal") {
            meta.world = prop.value.value;
          }
        }
      }
    }
    return meta;
  } catch {
    const m = code.match(/export\s+const\s+config\s*=\s*\{[\s\S]*?matches\s*:\s*\[([^\]]*)\]/);
    if (!m) return {};
    const matches = [...m[1]!.matchAll(/["']([^"']+)["']/g)].map((x) => x[1]!);
    return matches.length > 0 ? { matches } : {};
  }
}

/**
 * Discovers Plasmo root/`src` entrypoints (`popup.tsx`, `background.ts`, `contents/*.tsx`, `tabs/*`).
 */
export async function discoverPlasmoEntrypoints(
  rootDir: string,
  options: { writeAutoBg?: boolean } = {},
): Promise<DiscoveredEntrypoint[]> {
  const absRoot = resolve(rootDir);
  const searchBases = existsSync(join(absRoot, "src")) ? [join(absRoot, "src"), absRoot] : [absRoot];
  const patterns = [
    "background.{ts,js,mts,mjs}",
    "background/index.{ts,js,mts,mjs}",
    "{popup,options,sidepanel,newtab,devtools,sandbox}.{tsx,jsx,ts,js,html,vue,svelte}",
    "{popup,options,sidepanel,newtab,devtools,sandbox}/index.{tsx,jsx,ts,js,html,vue,svelte}",
    "contents/*.{tsx,jsx,ts,js}",
    "contents/*/index.{tsx,jsx,ts,js}",
    "tabs/*.{tsx,jsx,ts,js,html}",
    "tabs/*/index.{tsx,jsx,ts,js,html}",
    "sandboxes/*.{tsx,jsx,ts,js,html}",
  ];

  const seen = new Set<string>();
  const discovered: DiscoveredEntrypoint[] = [];

  for (const base of searchBases) {
    for (const pattern of patterns) {
      const glob = new Bun.Glob(pattern);
      for await (const rel of glob.scan({ cwd: base, onlyFiles: true })) {
        const norm = rel.replaceAll("\\", "/");
        if (norm.includes("node_modules/")) continue;
        const inputPath = join(base, rel);
        const isHtml = inputPath.endsWith(".html");
        const file = basename(norm);

        let kind: EntrypointKind;
        let name: string;
        if (norm.startsWith("background")) {
          kind = "background";
          name = "background";
        } else if (norm.startsWith("contents/")) {
          kind = "content";
          const stem = file.replace(/\.[^.]+$/, "");
          name = stem === "index" ? basename(dirname(norm)) : stem;
        } else if (norm.startsWith("sandboxes/")) {
          kind = "sandbox";
          name = file.replace(/\.[^.]+$/, "");
        } else if (norm.startsWith("tabs/")) {
          kind = "unlisted";
          const stem = file.replace(/\.[^.]+$/, "");
          name = stem === "index" ? basename(dirname(norm)) : stem;
        } else {
          const m = norm.match(/^(popup|options|sidepanel|newtab|devtools|sandbox)(?:\/index)?\./);
          kind = (m?.[1] as EntrypointKind) ?? "unlisted";
          name = kind;
        }

        const key = `${kind}:${name}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const entry: DiscoveredEntrypoint = { kind, name, inputPath, isHtml };
        if (kind === "content") {
          const meta = await extractPlasmoContentConfig(inputPath);
          Object.assign(entry, { matches: ["<all_urls>"], ...meta });
        }
        discovered.push(entry);
      }
    }
  }
  if (!seen.has("background:background") && options.writeAutoBg !== false) {
    const msgHandlers = await findPlasmoMessageHandlers(absRoot);
    if (msgHandlers.length > 0) {
      const autoBgDir = join(absRoot, ".bunext");
      const autoBgPath = join(autoBgDir, "background.ts");
      await mkdir(autoBgDir, { recursive: true });
      await writeFile(autoBgPath, generatePlasmoMessagesBridgeCode(msgHandlers), "utf8");
      discovered.push({ kind: "background", name: "background", inputPath: autoBgPath, isHtml: false });
    }
  }
  return discovered;
}

async function findPlasmoMessageHandlers(
  rootDir: string,
): Promise<Array<{ name: string; filePath: string }>> {
  const handlers: Array<{ name: string; filePath: string }> = [];
  const seen = new Set<string>();
  const bases = existsSync(join(rootDir, "src")) ? [join(rootDir, "src"), rootDir] : [rootDir];
  for (const base of bases) {
    const msgDir = join(base, "background", "messages");
    if (!existsSync(msgDir)) continue;
    const glob = new Bun.Glob("*.{ts,js,mts,mjs}");
    for await (const rel of glob.scan({ cwd: msgDir, onlyFiles: true })) {
      const name = basename(rel).replace(/\.[^.]+$/, "");
      if (seen.has(name)) continue;
      seen.add(name);
      handlers.push({ name, filePath: join(msgDir, rel) });
    }
  }
  return handlers;
}

function generatePlasmoMessagesBridgeCode(
  handlers: Array<{ name: string; filePath: string }>,
): string {
  const clientEntry = join(import.meta.dir, "client.ts").replaceAll("\\", "/");
  const imports = handlers
    .map((h, i) => `import * as __msg_${i} from ${JSON.stringify(h.filePath.replaceAll("\\", "/"))};`)
    .join("\n");
  const entries = handlers
    .map(
      (h, i) =>
        `  ${JSON.stringify(h.name)}: ((__msg_${i} as any).default ?? (__msg_${i} as any).handler),`,
    )
    .join("\n");
  return `${imports}
import { browser } from ${JSON.stringify(clientEntry)};

const __plasmoHandlers: Record<string, (req: any, res: any) => any> = {
${entries}
};

browser?.runtime?.onMessage?.addListener?.((msg: any, sender: any, sendResponse: (r: any) => void) => {
  const name = msg?.__plasmoMsg;
  if (!name || typeof __plasmoHandlers[name] !== "function") return false;
  let replied = false;
  const res = {
    send(data: unknown) {
      if (!replied) {
        replied = true;
        sendResponse(data);
      }
    },
  };
  Promise.resolve(__plasmoHandlers[name]({ name, body: msg.body, sender }, res)).catch((err) => {
    if (!replied) sendResponse({ error: err instanceof Error ? err.message : String(err) });
  });
  return true;
});
`;
}

function wrapPlasmoCsuiSource(
  sourcePath: string,
  source: string,
  clientImport: string,
  meta?: { matches?: string[]; runAt?: string; allFrames?: boolean; world?: string; importRaw?: boolean },
): string {
  const isCsui =
    /\bexport\s+default\b/.test(source) &&
    !/\bdefineContentScript\b/.test(source) &&
    !/export\s+default\s*\{\s*matches\b/.test(source);
  if (!isCsui) return source;

  const isTsx = sourcePath.endsWith(".tsx") || sourcePath.endsWith(".jsx");
  const modSpec = meta?.importRaw === false ? sourcePath.replaceAll("\\", "/") : `${sourcePath.replaceAll("\\", "/")}?plasmo-raw`;
  const absImport = JSON.stringify(modSpec);
  if (!isTsx) return source;

  const literalMatches = JSON.stringify(meta?.matches && meta.matches.length > 0 ? meta.matches : ["<all_urls>"]);
  const runAtLine = meta?.runAt ? `  runAt: ${JSON.stringify(meta.runAt)},\n` : "";
  const allFramesLine = meta?.allFrames !== undefined ? `  allFrames: ${JSON.stringify(meta.allFrames)},\n` : "";
  const worldLine = meta?.world ? `  world: ${JSON.stringify(meta.world)},\n` : "";

  return `import * as __PlasmoMod from ${absImport};
import { defineContentScript, createShadowRootUi } from ${JSON.stringify(clientImport)};
import { createElement } from "react";
import { createRoot } from "react-dom/client";

const __cfg = (__PlasmoMod as any).config ?? {};
const __Comp = (__PlasmoMod as any).default;
const __getAnchor = (__PlasmoMod as any).getInlineAnchor ?? (__PlasmoMod as any).getOverlayAnchor;
const __getAnchorList = (__PlasmoMod as any).getInlineAnchorList ?? (__PlasmoMod as any).getOverlayAnchorList;
const __getRootContainer = (__PlasmoMod as any).getRootContainer;
const __getShadowHostId = (__PlasmoMod as any).getShadowHostId;
const __mountShadowHost = (__PlasmoMod as any).mountShadowHost;
const __getStyle = (__PlasmoMod as any).getStyle;

async function __mountOneAnchor(anchorInput: any) {
  const anchorEl = anchorInput?.element ?? anchorInput;
  if (typeof __getRootContainer === "function") {
    const customContainer = await __getRootContainer({ anchor: anchorEl ? { element: anchorEl } : undefined });
    if (customContainer) {
      const root = createRoot(customContainer);
      root.render(createElement(__Comp, { anchor: anchorEl ? { element: anchorEl } : undefined }));
      return;
    }
  }
  const hostId = typeof __getShadowHostId === "function" ? await __getShadowHostId({ anchor: anchorEl ? { element: anchorEl } : undefined }) : "plasmo-csui";
  if (typeof __mountShadowHost === "function") {
    const host = document.createElement("div");
    if (hostId) host.id = String(hostId);
    const shadow = host.attachShadow({ mode: "open" });
    if (typeof __getStyle === "function") {
      const styleEl = __getStyle();
      if (styleEl?.textContent) {
        const s = document.createElement("style");
        s.textContent = styleEl.textContent;
        shadow.appendChild(s);
      }
    }
    const container = document.createElement("div");
    shadow.appendChild(container);
    await __mountShadowHost({ shadowHost: host, anchor: { element: anchorEl } });
    const root = createRoot(container);
    root.render(createElement(__Comp, { anchor: anchorEl ? { element: anchorEl } : undefined }));
    return;
  }
  const ui = createShadowRootUi({
    name: String(hostId || "plasmo-csui"),
    anchor: anchorEl ? () => anchorEl : (__getAnchor ?? "body"),
    watch: !anchorEl && Boolean(__getAnchor),
    css: typeof __getStyle === "function" ? __getStyle()?.textContent : undefined,
    onMount(container) {
      if (hostId && container.getRootNode() instanceof ShadowRoot) {
        ((container.getRootNode() as ShadowRoot).host as HTMLElement).id = String(hostId);
      }
      const root = createRoot(container);
      root.render(createElement(__Comp, { anchor: anchorEl ? { element: anchorEl } : undefined }));
      return () => root.unmount();
    },
  });
  ui.mount();
}

export default defineContentScript({
  matches: ${literalMatches},
${runAtLine}${allFramesLine}${worldLine}  async main() {
    if (typeof __Comp !== "function") return;
    if (typeof __getAnchorList === "function") {
      const list = Array.from((await __getAnchorList()) ?? []);
      for (const item of list) await __mountOneAnchor(item);
      return;
    }
    await __mountOneAnchor(undefined);
  },
});
`;
}

/**
 * BunPlugin compatibility layer for zero-move Plasmo projects:
 * aliases `@plasmohq/storage`, `@plasmohq/storage/hook`, `@plasmohq/messaging`,
 * and auto-wraps `contents/*.tsx` CSUI components with `defineContentScript` + `createShadowRootUi`.
 */
export function createPlasmoCompatPlugin(rootDir: string): BunPlugin {
  const reactEntry = resolveRuntimeModule("react");
  const storageEntry = resolveRuntimeModule("storage");
  const clientEntry = resolveRuntimeModule("client");

  return {
    name: "bunext-plasmo-compat",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:bunext-plasmo-messages$/ }, () => ({
        path: "virtual:bunext-plasmo-messages",
        namespace: "bunext-plasmo-msgs",
      }));
      builder.onLoad({ filter: /.*/, namespace: "bunext-plasmo-msgs" }, async () => {
        const handlers = await findPlasmoMessageHandlers(rootDir);
        return {
          contents: handlers.length > 0 ? generatePlasmoMessagesBridgeCode(handlers) : "",
          loader: "ts",
        };
      });
      builder.onLoad({ filter: /[\\/]background(?:[\\/]index)?\.(ts|js|mts|mjs)$/ }, async (args) => {
        if (args.path.replaceAll("\\", "/").endsWith("/.bunext/background.ts")) return undefined;
        const handlers = await findPlasmoMessageHandlers(rootDir);
        if (handlers.length === 0) return undefined;
        const src = await Bun.file(args.path).text();
        if (src.includes("virtual:bunext-plasmo-messages")) return undefined;
        return {
          contents: `import "virtual:bunext-plasmo-messages";\n${src}`,
          loader: args.path.endsWith(".js") || args.path.endsWith(".mjs") ? "js" : "ts",
        };
      });
      builder.onResolve({ filter: /\?plasmo-raw$/ }, (args) => ({
        path: args.path.replace(/\?plasmo-raw$/, ""),
        namespace: "bunext-plasmo-raw",
      }));
      builder.onLoad({ filter: /.*/, namespace: "bunext-plasmo-raw" }, async (args) => ({
        contents: await Bun.file(args.path).text(),
        loader: args.path.endsWith(".jsx") ? "jsx" : "tsx",
      }));
      builder.onResolve({ filter: /^(data-url|url):/ }, (args) => {
        const prefix = args.path.startsWith("data-url:") ? "data-url:" : "url:";
        const rawSpec = args.path.slice(prefix.length);
        const baseRoot = existsSync(join(rootDir, "src")) ? join(rootDir, "src") : rootDir;
        let resolvedPath: string;
        if (rawSpec.startsWith("~/") || rawSpec.startsWith("@/")) {
          resolvedPath = join(baseRoot, rawSpec.slice(2));
        } else if (rawSpec.startsWith("~~/") || rawSpec.startsWith("@@/")) {
          resolvedPath = join(rootDir, rawSpec.slice(3));
        } else if (rawSpec.startsWith("~")) {
          resolvedPath = join(rootDir, rawSpec.slice(1));
        } else {
          resolvedPath = resolve(args.resolveDir || dirname(args.importer), rawSpec);
        }
        if (!existsSync(resolvedPath)) return undefined;
        return { namespace: "ext-url", path: `${resolvedPath}?ext-url` };
      });
      builder.onResolve({ filter: /^(data-text|data-base64):/ }, (args) => {
        const prefix = args.path.startsWith("data-base64:") ? "data-base64:" : "data-text:";
        const rawSpec = args.path.slice(prefix.length);
        const baseRoot = existsSync(join(rootDir, "src")) ? join(rootDir, "src") : rootDir;
        let resolvedPath: string;
        if (rawSpec.startsWith("~/") || rawSpec.startsWith("@/")) {
          resolvedPath = join(baseRoot, rawSpec.slice(2));
        } else if (rawSpec.startsWith("~~/") || rawSpec.startsWith("@@/")) {
          resolvedPath = join(rootDir, rawSpec.slice(3));
        } else if (rawSpec.startsWith("~")) {
          resolvedPath = join(rootDir, rawSpec.slice(1));
        } else {
          resolvedPath = resolve(args.resolveDir || dirname(args.importer), rawSpec);
        }
        return {
          path: `${prefix}${resolvedPath}`,
          namespace: "bunext-plasmo-scheme",
        };
      });
      builder.onLoad({ filter: /.*/, namespace: "bunext-plasmo-scheme" }, async (args) => {
        const isBase64 = args.path.startsWith("data-base64:");
        const filePath = args.path.slice(isBase64 ? "data-base64:".length : "data-text:".length);
        if (!isBase64) {
          const text = await Bun.file(filePath).text();
          return { contents: `export default ${JSON.stringify(text)};`, loader: "js" };
        }
        const bytes = await Bun.file(filePath).bytes();
        const ext = filePath.split(".").pop()?.toLowerCase() ?? "bin";
        const mime = ext === "png" ? "image/png" : ext === "svg" ? "image/svg+xml" : "application/octet-stream";
        return {
          contents: `export default ${JSON.stringify(`data:${mime};base64,${Buffer.from(bytes).toString("base64")}`)};`,
          loader: "js",
        };
      });
      builder.onResolve({ filter: /^@plasmohq\/storage\/hook$/ }, () => ({
        path: reactEntry,
      }));
      builder.onResolve({ filter: /^@plasmohq\/storage$/ }, () => ({
        path: "bunext-plasmo-storage",
        namespace: "bunext-plasmo",
      }));
      builder.onResolve({ filter: /^@plasmohq\/messaging$/ }, () => ({
        path: "bunext-plasmo-messaging",
        namespace: "bunext-plasmo",
      }));

      builder.onLoad({ filter: /^bunext-plasmo-storage$/, namespace: "bunext-plasmo" }, () => ({
        contents: `import { storage } from ${JSON.stringify(storageEntry)};
export class Storage {
  constructor(opts = {}) { this.area = opts.area ?? "sync"; }
  async get(key) { return storage.defineItem(\`\${this.area}:\${key}\`, { fallback: undefined }).getValue(); }
  async set(key, value) { return storage.defineItem(\`\${this.area}:\${key}\`, { fallback: value }).setValue(value); }
  async remove(key) { return storage.defineItem(\`\${this.area}:\${key}\`, { fallback: undefined }).removeValue(); }
  watch(map) {
    const unsubs = Object.entries(map).map(([k, cb]) =>
      storage.defineItem(\`\${this.area}:\${k}\`, { fallback: undefined }).watch((n, o) => cb({ newValue: n, oldValue: o }))
    );
    return () => unsubs.forEach((u) => u());
  }
}
export class SecureStorage extends Storage {
  async setPassword(pw) { this.pw = pw; }
  _requirePw() {
    if (!this.pw) throw new Error("[bunext/plasmo] SecureStorage requires setPassword(password) before get/set.");
    return this.pw;
  }
  async get(key) { return storage.defineSecureItem(\`\${this.area}:\${key}\`, { fallback: undefined, password: this._requirePw() }).getValue(); }
  async set(key, value) { return storage.defineSecureItem(\`\${this.area}:\${key}\`, { fallback: value, password: this._requirePw() }).setValue(value); }
}
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^bunext-plasmo-messaging$/, namespace: "bunext-plasmo" }, () => ({
        contents: `import { browser } from ${JSON.stringify(clientEntry)};
export async function sendToBackground(req) {
  return browser.runtime.sendMessage({ __plasmoMsg: req.name, body: req.body });
}
export async function sendToContentScript(req) {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return undefined;
  return browser.tabs.sendMessage(tab.id, { __plasmoMsg: req.name, body: req.body });
}
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /[\\/]contents[\\/][^\\/]+\.(tsx|jsx)$/ }, async (args) => {
        if (args.namespace === "bunext-plasmo-raw") return undefined;
        const src = await Bun.file(args.path).text();
        const wrapped = wrapPlasmoCsuiSource(args.path, src, clientEntry);
        if (wrapped === src) return undefined;
        return { contents: wrapped, loader: "tsx" };
      });
    },
  };
}

function rewritePlasmoImports(code: string): string {
  return code
    .replace(/from\s+["']@plasmohq\/storage\/hook["']/g, 'from "bunext/react"')
    .replace(/from\s+["']@plasmohq\/storage["']/g, 'from "bunext/client"')
    .replace(/from\s+["']@plasmohq\/messaging["']/g, 'from "bunext/client"')
    .replace(/from\s+(["'])data-text:([^"']+)\1/g, 'from $1$2?raw$1')
    .replace(/from\s+(["'])data-base64:([^"']+)\1/g, 'from $1$2?inline$1');
}

/**
 * Migrates a Plasmo project (`popup.tsx`, `contents/*.tsx`, `package.json#manifest`, `assets/`)
 * into a native `bunext` layout (`bunext.config.ts`, `entrypoints/`, `public/`).
 */
export async function migratePlasmoProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean } = {},
): Promise<PlasmoMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const isPlasmo = isPlasmoProject(absRoot);
  const actions: PlasmoMigrationAction[] = [];
  const warnings: string[] = [];

  if (!isPlasmo) {
    warnings.push('No "plasmo" dependency found in package.json; scanning Plasmo conventions anyway.');
  }

  const manifest = readPlasmoPackageManifest(absRoot);
  const configOut = join(absRoot, "bunext.config.ts");
  if (!existsSync(configOut)) {
    const hasLocalBunext = existsSync(join(absRoot, "node_modules", "bunext"));
    const header = hasLocalBunext
      ? `import { defineConfig } from "bunext";\n\n`
      : `const defineConfig = <T,>(c: T): T => c;\n\n`;
    const configCode = `${header}export default defineConfig({\n  manifest: ${JSON.stringify(manifest, null, 2)},\n});\n`;
    actions.push({
      kind: "create",
      to: configOut,
      description: "Generate bunext.config.ts from package.json manifest",
    });
    if (!dryRun) await writeFile(configOut, configCode, "utf8");
  }

  const entrypoints = await discoverPlasmoEntrypoints(absRoot, { writeAutoBg: !dryRun });
  const outEntryDir = join(absRoot, "entrypoints");
  if (!dryRun) await mkdir(outEntryDir, { recursive: true });

  for (const ep of entrypoints) {
    const ext = ep.inputPath.slice(ep.inputPath.lastIndexOf("."));
    const destName =
      ep.kind === "content" ? `${ep.name}.content${ext}` : `${ep.name}${ext}`;
    const destPath = join(outEntryDir, destName);
    if (existsSync(destPath)) continue;

    const raw = await readFile(ep.inputPath, "utf8");
    const srcDirOfEp = dirname(ep.inputPath);
    const rebased = raw.replace(
      /(from\s+|import\s*\(\s*|import\s+)(["'])(\.\.?\/[^"']+)\2/g,
      (_m, prefix, q, spec) => {
        const targetAbs = resolve(srcDirOfEp, spec);
        let rel = relative(outEntryDir, targetAbs).replaceAll("\\", "/");
        if (!rel.startsWith(".")) rel = `./${rel}`;
        return `${prefix}${q}${rel}${q}`;
      },
    );
    let nextCode = rewritePlasmoImports(rebased);
    if (
      ep.kind === "content" &&
      (ext === ".tsx" || ext === ".jsx") &&
      !/\bdefineContentScript\b/.test(raw) &&
      /\bexport\s+default\b/.test(raw)
    ) {
      let relOrig = relative(outEntryDir, ep.inputPath).replaceAll("\\", "/");
      if (!relOrig.startsWith(".")) relOrig = `./${relOrig}`;
      nextCode = wrapPlasmoCsuiSource(relOrig, nextCode, "bunext/client", {
        matches: ep.matches,
        runAt: ep.runAt,
        allFrames: ep.allFrames,
        world: ep.world,
        importRaw: false,
      });
    }

    actions.push({
      kind: "transform",
      from: ep.inputPath,
      to: destPath,
      description: `Migrate ${ep.kind} entrypoint to entrypoints/${destName}`,
    });
    if (!dryRun) await writeFile(destPath, nextCode, "utf8");
  }

  const assetsDir = join(absRoot, "assets");
  if (existsSync(assetsDir)) {
    const publicDir = join(absRoot, "public");
    const glob = new Bun.Glob("**/*");
    for await (const rel of glob.scan({ cwd: assetsDir, onlyFiles: true })) {
      const src = join(assetsDir, rel);
      const dest = join(publicDir, rel);
      actions.push({ kind: "copy", from: src, to: dest, description: `Copy asset ${rel} -> public/${rel}` });
      if (!dryRun) {
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(src, dest);
      }
    }
  }

  return {
    rootDir: absRoot,
    dryRun,
    isPlasmo,
    actions,
    warnings,
  };
}
