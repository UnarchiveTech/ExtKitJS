import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { copyStaticAssets } from "./assets";
import { loadConfig, createExtkitLogger, type LoadConfigOverrides } from "./config";
import { discoverEntrypoints } from "./entrypoints";
import { generateIcons } from "./icons";
import { loadAutoFrameworkPlugins, loadBunTailwindPlugin } from "./frameworks";
import {
  collectPlasmoEnvDefines,
  createPlasmoCompatPlugin,
  detectPlasmoFeatureWarnings,
  isPlasmoProject,
  parsePlasmoTargetSpec,
} from "./plasmo";
import { detectExtensionJsRspackWarning } from "./extensionjs-migrate";
import {
  createAliasPlugin,
  createAutoImportsPlugin,
  createExtensionAssetsPlugin,
  createJsoncPlugin,
  createMainWorldAssetsPlugin,
  createMonorepoPackageFallbackPlugin,
  createPublicPassthroughPlugin,
  resolveRuntimeModule,
  createQueryImportsPlugin,
} from "./prepare";
import { createRpcPlugin } from "./rpc-plugin";
import { buildWithViteFallback } from "./vite-fallback";
import {
  explainManifestPermissions,
  generateManifest,
  readPackageMeta,
  type BuiltContentOutput,
  type ManifestBuildInputs,
} from "./manifest";
import type { BuildPluginPassReport, BuildResult } from "./types";

const BUN_RTL_LANG_LIST =
  ":lang(ae),:lang(ar),:lang(arc),:lang(bcc),:lang(bqi),:lang(ckb),:lang(dv),:lang(fa),:lang(glk),:lang(he),:lang(ku),:lang(mzn),:lang(nqo),:lang(pnb),:lang(ps),:lang(sd),:lang(ug),:lang(ur),:lang(yi)";

/**
 * Collapses Bun's legacy `:dir(rtl)`/`:dir(ltr)` lowering (`:-webkit-any(:lang(...))` + `:is(:lang(...))`)
 * back to native `:dir(rtl)`/`:dir(ltr)` for modern MV3 extension browsers (Chrome 120+, Firefox 49+).
 */
export function compactDirCssSelectors(css: string): string {
  if (!css.includes(":lang(ae)")) return css;
  const escaped = BUN_RTL_LANG_LIST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css
    .replace(
      new RegExp(
        `([^,{};]+):not\\(:-webkit-any\\(${escaped}\\)\\)(\\{[^}]*\\})\\1:not\\(:is\\(${escaped}\\)\\)\\2`,
        "g",
      ),
      "$1:dir(ltr)$2",
    )
    .replace(
      new RegExp(
        `([^,{};]+):-webkit-any\\(${escaped}\\)(\\{[^}]*\\})\\1:is\\(${escaped}\\)\\2`,
        "g",
      ),
      "$1:dir(rtl)$2",
    )
    .replace(new RegExp(`:not\\(:(?:is|-webkit-any|-moz-any)\\(${escaped}\\)\\)`, "g"), ":dir(ltr)")
    .replace(new RegExp(`:(?:is|-webkit-any|-moz-any)\\(${escaped}\\)`, "g"), ":dir(rtl)");
}

function splitTopLevelCssRules(css: string): string[] {
  const rules: string[] = [];
  let depth = 0;
  let start = 0;
  let inQuote: string | null = null;
  let inComment = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    const next = css[i + 1];
    if (inComment) {
      if (ch === "*" && next === "/") {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inQuote) {
      if (ch === "\\") {
        i++;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        const chunk = css.slice(start, i + 1).trim();
        if (chunk) rules.push(chunk);
        start = i + 1;
      }
    } else if (ch === ";" && depth === 0) {
      const chunk = css.slice(start, i + 1).trim();
      if (chunk) rules.push(chunk);
      start = i + 1;
    }
  }
  const tail = css.slice(start).trim();
  if (tail) rules.push(tail);
  return rules;
}

/**
 * Extracts identical CSS rules duplicated across >=2 split UI chunk stylesheets into
 * a single `chunks/shared-styles.css` imported by those chunks.
 */
export async function deduplicateSharedCssChunks(
  cssPaths: string[],
  outDir: string,
): Promise<string | undefined> {
  const chunkCss = cssPaths.filter((p) => {
    const rel = relative(outDir, p).replaceAll("\\", "/");
    return rel.startsWith("chunks/") && !rel.endsWith("/shared-styles.css");
  });
  if (chunkCss.length < 2) return undefined;

  const parsed = new Map<string, string[]>();
  const ruleFileCount = new Map<string, number>();
  for (const p of chunkCss) {
    const rules = splitTopLevelCssRules(await Bun.file(p).text());
    parsed.set(p, rules);
    const seenInFile = new Set<string>();
    for (const r of rules) {
      if (r.startsWith("@import") || r.startsWith("@charset") || r.length < 48) continue;
      if (!seenInFile.has(r)) {
        seenInFile.add(r);
        ruleFileCount.set(r, (ruleFileCount.get(r) ?? 0) + 1);
      }
    }
  }

  const sharedSet = new Set<string>();
  const sharedOrdered: string[] = [];
  let savedBytes = 0;
  for (const rules of parsed.values()) {
    for (const r of rules) {
      if ((ruleFileCount.get(r) ?? 0) >= 2 && !sharedSet.has(r)) {
        sharedSet.add(r);
        sharedOrdered.push(r);
        savedBytes += r.length * ((ruleFileCount.get(r) ?? 2) - 1);
      }
    }
  }
  if (sharedOrdered.length === 0 || savedBytes < 256) return undefined;

  const sharedPath = join(outDir, "chunks", "shared-styles.css");
  await mkdir(dirname(sharedPath), { recursive: true });
  await Bun.write(sharedPath, sharedOrdered.join("\n") + "\n");

  for (const [p, rules] of parsed.entries()) {
    if (!rules.some((r) => sharedSet.has(r))) continue;
    const remaining = rules.filter((r) => !sharedSet.has(r));
    await Bun.write(p, `@import "./shared-styles.css";\n${remaining.join("\n")}\n`);
  }
  return sharedPath;
}

function formatBuildLogs(logs: Array<{ level: string; message: string }>) {
  return logs.map((l) => `${l.level}: ${l.message}`).join("\n");
}

async function sanitizeIifeImportMeta(jsPaths: string[], envObj: Record<string, unknown>) {
  const envJson = JSON.stringify(envObj);
  const urlExpr =
    '((typeof chrome!=="undefined"&&chrome.runtime?.getURL)?chrome.runtime.getURL(""):(typeof location!=="undefined"?location.href:""))';
  for (const jsPath of jsPaths) {
    const code = await Bun.file(jsPath).text();
    if (!code.includes("import.meta")) continue;
    const sanitized = code
      .replaceAll("import.meta.env", `(${envJson})`)
      .replaceAll("import.meta.url", urlExpr)
      .replaceAll("import.meta", `({env:${envJson},url:${urlExpr}})`);
    await Bun.write(jsPath, sanitized);
  }
}

/**
 * Guards destructive `rm(outDir)` operations so an accidental root/src/ancestor `outDir`
 * cannot wipe project source files.
 */
export function assertSafeOutDir(outDir: string, rootDir: string, srcDir?: string): void {
  const norm = (p: string) => {
    const abs = resolve(p);
    try {
      return existsSync(abs) ? realpathSync(abs) : abs;
    } catch {
      return abs;
    }
  };
  const out = norm(outDir);
  const root = norm(rootDir);
  const src = srcDir ? norm(srcDir) : root;
  const fsRoot = resolve(out, "/");
  if (out === fsRoot || out === root || out === src) {
    throw new Error(`Refusing to delete protected directory as outDir: ${out}`);
  }
  if (root.startsWith(out + sep) || src.startsWith(out + sep)) {
    throw new Error(`Refusing to delete ancestor directory as outDir: ${out}`);
  }
}

async function ensureDevExtensionKey(rootDir: string): Promise<string> {
  const keyPath = join(rootDir, ".extkit", "dev-key.txt");
  if (existsSync(keyPath)) {
    const existing = (await Bun.file(keyPath).text()).trim();
    if (existing) return existing;
  }
  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const keyB64 = Buffer.from(publicKey).toString("base64");
  await mkdir(join(rootDir, ".extkit"), { recursive: true });
  await Bun.write(keyPath, keyB64 + "\n");
  return keyB64;
}

export interface CachedPassRecord {
  deps: Set<string>;
  relOutputs: string[];
  backgroundRel?: string;
  htmlFiles?: Record<string, string>;
  unlistedHtmlRels?: string[];
  unlistedJsRel?: string;
  contentOutput?: { jsRels: string[]; cssRels: string[]; assetRels: string[] };
  hasWasm?: boolean;
}

export interface BuildSessionCache {
  entrypointsByDir?: Map<string, Awaited<ReturnType<typeof discoverEntrypoints>>>;
  tailwindPlugins?: Map<string, Awaited<ReturnType<typeof loadBunTailwindPlugin>>>;
  autoFrameworks?: Map<string, ReturnType<typeof loadAutoFrameworkPlugins>>;
  passCache?: Map<string, CachedPassRecord>;
  hasBrowserBranchingByDir?: Map<string, boolean>;
  crossBrowserHtml?: { key: string; outDir: string; record: CachedPassRecord };
}

export function scopePluginToPasses(
  passes: import("./types").BuildPassKind[],
  plugin: import("bun").BunPlugin,
): import("./types").ExtkitPlugin {
  return { ...plugin, passes };
}

function filterPluginsForFormat(
  plugins: import("./types").ExtkitPlugin[],
  format: "esm" | "iife",
  pass?: import("./types").BuildPassKind,
): import("bun").BunPlugin[] {
  return plugins.filter((p) => {
    if (format === "iife" && p.name === "extkit-packed-locales") return false;
    if (pass && p.passes && !p.passes.includes(pass)) return false;
    return true;
  });
}

async function detectBrowserEnvBranching(srcDir: string): Promise<boolean> {
  if (!existsSync(srcDir)) return false;
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,vue,svelte}");
  for await (const rel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    const norm = rel.replaceAll("\\", "/");
    if (norm.includes("node_modules/") || norm.startsWith("dist/") || norm.startsWith(".extkit/")) continue;
    try {
      const txt = await Bun.file(join(srcDir, rel)).text();
      if (/\bimport\.meta\.env\.(?:BROWSER|CHROME|FIREFOX|SAFARI|EDGE|OPERA)\b/.test(txt)) {
        return true;
      }
    } catch {}
  }
  return false;
}

export interface BuildOptions extends LoadConfigOverrides {
  devReloadPort?: number;
  /** `wsUrl` of the active dev control bridge; injects the runtime control client. */
  devControlUrl?: string;
  plugins?: import("bun").BunPlugin[];
  sessionCache?: BuildSessionCache;
  changedFile?: string;
  changedFiles?: string[];
}

function createDepTrackerPlugin(deps: Set<string>): import("bun").BunPlugin {
  const recordPath = (rawPath: string) => {
    if (!rawPath || rawPath.startsWith("extkitjs")) return;
    const clean = rawPath.replace(/\?(ext-url|raw|inline|url|worker)$/, "");
    if (existsSync(clean)) deps.add(resolve(clean));
  };
  return {
    name: "extkit-dep-tracker",
    setup(builder) {
      builder.onResolve({ filter: /^\./ }, (args) => {
        if (args.resolveDir) {
          recordPath(resolve(args.resolveDir, args.path));
        }
        return undefined;
      });
      builder.onLoad({ filter: /.*/ }, (args) => {
        recordPath(args.path);
        return undefined;
      });
    },
  };
}

function isGlobalInvalidatorFile(changedAbs: string): boolean {
  const b = basename(changedAbs).toLowerCase();
  return (
    b.startsWith("extkit.config.") ||
    b.startsWith("wxt.config.") ||
    b === "package.json" ||
    b === "tsconfig.json" ||
    b.startsWith(".env")
  );
}

function createDevReloadSnippet(port: number): string {
  return `
// --- extkit dev reloader ---
(() => {
  if (typeof chrome === "undefined" || !chrome.runtime?.reload) return;
  let timer;
  function connect() {
    try {
      const ws = new WebSocket("ws://127.0.0.1:${port}/__extkit_reload");
      const emitEv = (event) => {
        try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: "event", event })); } catch {}
      };
      ws.onopen = () => emitEv({ kind: "sw-startup" });
      ws.onmessage = (ev) => {
        if (ev.data === "reload") {
          chrome.runtime.reload();
          return;
        }
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg?.type === "content-hmr" && Array.isArray(msg.scripts)) {
            if (chrome.scripting?.executeScript && chrome.tabs?.query) {
              for (const s of msg.scripts) {
                chrome.tabs.query({ url: s.matches || ["<all_urls>"] }, (tabs) => {
                  if (chrome.runtime.lastError || !tabs) return;
                  for (const tab of tabs) {
                    if (tab.id == null) continue;
                    const target = { tabId: tab.id, allFrames: Boolean(s.allFrames) };
                    chrome.scripting.executeScript(
                      {
                        target,
                        func: () => {
                          window.dispatchEvent(new CustomEvent("__extkit_cs_cleanup"));
                        },
                      },
                      () => {
                        void chrome.runtime.lastError;
                        chrome.scripting.executeScript(
                          {
                            target,
                            files: [s.file],
                            world: s.world === "MAIN" ? "MAIN" : "ISOLATED",
                          },
                          () => {
                            const err = chrome.runtime.lastError;
                            emitEv({
                              kind: err ? "content-injection-failed" : "content-injection",
                              target: s.file,
                              url: tab.url,
                              frame: s.allFrames ? "all" : "top",
                              world: s.world === "MAIN" ? "MAIN" : "ISOLATED",
                              ...(err ? { error: err.message } : {}),
                            });
                          },
                        );
                      },
                    );
                  }
                });
              }
              return;
            }
            chrome.runtime.reload();
            return;
          }
          if (msg?.type === "reload" && (!msg.target || msg.target === "background" || msg.target === "manifest" || msg.target === "content")) {
            chrome.runtime.reload();
          }
        } catch {}
      };
      ws.onclose = () => {
        clearTimeout(timer);
        timer = setTimeout(connect, 1000);
      };
    } catch {
      clearTimeout(timer);
      timer = setTimeout(connect, 1000);
    }
  }
  connect();
})();
`;
}

function createDevControlSnippet(wsUrl: string): string {
  const endpoint = JSON.stringify(wsUrl);
  return `
// --- extkit control client ---
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api || typeof WebSocket === "undefined") return;
  const AREAS = ["local", "sync", "session", "managed"];
  let socket;
  let retry = 1000;
  let stopped = false;
  const send = (frame) => {
    try {
      if (socket && socket.readyState === 1) socket.send(JSON.stringify(frame));
    } catch {}
  };
  const parseKey = (raw) => {
    const idx = raw.indexOf(":");
    if (idx > 0) {
      const area = raw.slice(0, idx);
      if (AREAS.includes(area)) return { area, key: raw.slice(idx + 1) };
    }
    return { area: "local", key: raw };
  };
  const storageOp = async (payload) => {
    const op = String(payload.op || "get");
    const target = parseKey(String(payload.key || ""));
    if (!target.key) throw new Error("storage: key is required");
    const area = api.storage && api.storage[target.area];
    if (!area) throw new Error("storage." + target.area + " is unavailable in this context");
    if (op === "get") {
      const res = await area.get(target.key);
      return { op, area: target.area, key: target.key, value: res ? (res[target.key] ?? null) : null };
    }
    if (op === "set") {
      const value = payload.value;
      await area.set({ [target.key]: value });
      return { op, area: target.area, key: target.key, value };
    }
    if (op === "remove") {
      await area.remove(target.key);
      return { op, area: target.area, key: target.key, removed: true };
    }
    throw new Error('unknown storage op "' + op + '" (expected get, set or remove)');
  };
  const actOp = async (payload) => {
    const actionApi = api.action || api.browserAction;
    const openPopup = actionApi && actionApi.openPopup;
    if (typeof openPopup === "function") {
      try {
        await openPopup.call(actionApi);
        return { acted: true, target: "action-popup" };
      } catch {}
    }
    try {
      if (typeof CustomEvent === "function") {
        globalThis.dispatchEvent(new CustomEvent("extkit:act", { detail: payload }));
      }
    } catch {}
    return { acted: false, dispatched: true, event: "extkit:act" };
  };
  const dispatch = (action, payload) => {
    if (action === "storage") return storageOp(payload || {});
    if (action === "act") return actOp(payload || {});
    return Promise.reject(new Error('No runtime handler for "' + action + '"'));
  };
  const connect = () => {
    if (stopped) return;
    try {
      socket = new WebSocket(${endpoint});
    } catch {
      setTimeout(connect, retry);
      return;
    }
    socket.onopen = () => {
      retry = 1000;
    };
    socket.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!msg || msg.type !== "command" || typeof msg.action !== "string") return;
      let reply;
      try {
        reply = { type: "rpc:result", id: msg.id, ok: true, result: await dispatch(msg.action, msg.payload) };
      } catch (err) {
        reply = { type: "rpc:result", id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (msg.id) send(reply);
    };
    socket.onclose = () => {
      if (stopped) return;
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, 10000);
    };
  };
  connect();
})();
`;
}

export function createDevControlSnippetForTest(wsUrl: string): string {
  return createDevControlSnippet(wsUrl);
}

const outDirLocks = new Map<string, Promise<void>>();

async function withOutDirLock<T>(outDir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(outDir);
  const prev = outDirLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => {
    release = r;
  });
  outDirLocks.set(key, next);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (outDirLocks.get(key) === next) {
      outDirLocks.delete(key);
    }
  }
}

async function swapStagedOutDir(stageDir: string, finalOutDir: string): Promise<void> {
  const backupDir = `${finalOutDir}.__extkit_prev_${process.pid}_${Date.now()}`;
  let movedExisting = false;
  if (existsSync(finalOutDir)) {
    await rename(finalOutDir, backupDir);
    movedExisting = true;
  }
  try {
    try {
      await rename(stageDir, finalOutDir);
    } catch (e: any) {
      if (e?.code === "EPERM" || e?.code === "EBUSY") {
        await Bun.sleep(50);
        await rename(stageDir, finalOutDir);
      } else {
        throw e;
      }
    }
  } catch (err) {
    if (movedExisting && !existsSync(finalOutDir) && existsSync(backupDir)) {
      await rename(backupDir, finalOutDir).catch(() => {});
    }
    throw err;
  }
  if (movedExisting && existsSync(backupDir)) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface CaseMismatchFinding {
  file: string;
  specifier: string;
  actualPath: string;
}

const CASE_EXTS = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".css", ".json", ".jsonc"];

/**
 * Checks relative imports in source files against exact on-disk directory entry casing
 * so Windows/macOS builds catch casing mismatches before Linux CI fails.
 */
export async function findCaseMismatchImports(
  files: string[],
): Promise<CaseMismatchFinding[]> {
  const findings: CaseMismatchFinding[] = [];
  const importRe = /(?:from|import)\s*["'](\.[^"'\n?#]+)["']/g;
  const dirCache = new Map<string, Map<string, string>>();

  const exactSegment = (dir: string, seg: string): string | undefined => {
    let map = dirCache.get(dir);
    if (!map) {
      map = new Map<string, string>();
      try {
        for (const entry of readdirSync(dir)) {
          map.set(entry.toLowerCase(), entry);
        }
      } catch {
        return undefined;
      }
      dirCache.set(dir, map);
    }
    return map.get(seg.toLowerCase());
  };

  for (const file of files) {
    if (!existsSync(file) || !/\.(ts|tsx|js|jsx|mts|mjs)$/.test(file)) continue;
    const text = await Bun.file(file).text();
    const baseDir = dirname(file);
    let m: RegExpExecArray | null;
    importRe.lastIndex = 0;
    while ((m = importRe.exec(text)) !== null) {
      const spec = m[1]!;
      const resolvedBase = resolve(baseDir, spec);
      const parent = dirname(resolvedBase);
      const targetBase = basename(resolvedBase);
      for (const ext of CASE_EXTS) {
        const expectedName = targetBase + ext;
        const actualName = exactSegment(parent, expectedName);
        if (!actualName) continue;
        if (actualName !== expectedName) {
          findings.push({
            file,
            specifier: spec,
            actualPath: join(parent, actualName),
          });
        }
        break;
      }
    }
  }
  return findings;
}

/**
 * Discovers extension packages in a monorepo (`apps/*`, `packages/*`, `extensions/*`, or root)
 * and filters to those impacted by `changedFiles` (rebuilding all if shared root files changed).
 */
export function findAffectedExtensions(
  workspaceRoot: string,
  changedFiles: string[],
): string[] {
  const absRoot = resolve(workspaceRoot);
  const candidates: string[] = [];
  const isExtensionDir = (dir: string) =>
    existsSync(join(dir, "entrypoints")) ||
    existsSync(join(dir, "src", "entrypoints")) ||
    existsSync(join(dir, "extkit.config.ts")) ||
    existsSync(join(dir, "extkit.config.json"));

  if (isExtensionDir(absRoot)) candidates.push(absRoot);
  for (const parent of ["apps", "packages", "extensions"]) {
    const parentDir = join(absRoot, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = join(parentDir, entry.name);
      if (isExtensionDir(sub)) candidates.push(sub);
    }
  }

  if (changedFiles.length === 0) return [];
  const normChanged = changedFiles.map((f) => resolve(absRoot, f).replaceAll("\\", "/").toLowerCase());
  const sharedRootTouched = normChanged.some((f) => {
    const rel = f.slice(absRoot.replaceAll("\\", "/").toLowerCase().length + 1);
    return rel === "package.json" || rel === "bun.lock" || rel.startsWith("packages/shared/");
  });
  if (sharedRootTouched) return candidates;

  return candidates.filter((dir) => {
    const prefix = dir.replaceAll("\\", "/").toLowerCase() + "/";
    return normChanged.some((f) => f.startsWith(prefix));
  });
}

export async function buildExtension(
  rootDir = process.cwd(),
  options: BuildOptions = {},
): Promise<BuildResult> {
  const started = performance.now();
  const tConfigStart = performance.now();
  let config = await loadConfig(rootDir, {
    browser: options.browser,
    vendorVersion: options.vendorVersion,
    manifestVersion: options.manifestVersion,
    mode: options.devReloadPort ? "development" : options.mode,
    dropConsole: options.dropConsole,
    copyIgnore: options.copyIgnore,
    compileIgnore: options.compileIgnore,
    filterEntrypoints: options.filterEntrypoints,
    debug: options.debug,
  });
  const configMs = Math.round((performance.now() - tConfigStart) * 100) / 100;
  const tDiscoverStart = performance.now();
  const cache = options.sessionCache;
  let entrypoints = cache?.entrypointsByDir?.get(config.entrypointsDir);
  if (!entrypoints) {
    entrypoints = [...(await discoverEntrypoints(config.entrypointsDir))];
    const seenKeys = new Set(entrypoints.map((e) => `${e.kind}:${e.name}`));
    if (config.folders?.scripts) {
      const scriptsDir = resolve(config.rootDir, config.folders.scripts);
      if (existsSync(scriptsDir)) {
        for await (const rel of new Bun.Glob("*.{ts,tsx,js,jsx,mts,mjs}").scan({ cwd: scriptsDir, onlyFiles: true })) {
          const stem = rel.replace(/\.[^.]+$/, "");
          if (seenKeys.has(`unlisted:${stem}`)) continue;
          seenKeys.add(`unlisted:${stem}`);
          entrypoints.push({ kind: "unlisted", name: stem, inputPath: join(scriptsDir, rel), isHtml: false });
        }
      }
    }
    if (config.folders?.pages) {
      const pagesDir = resolve(config.rootDir, config.folders.pages);
      if (existsSync(pagesDir)) {
        for await (const rel of new Bun.Glob("*.{html,htm}").scan({ cwd: pagesDir, onlyFiles: true })) {
          const stem = rel.replace(/\.[^.]+$/, "");
          if (seenKeys.has(`unlisted:${stem}`)) continue;
          seenKeys.add(`unlisted:${stem}`);
          entrypoints.push({ kind: "unlisted", name: stem, inputPath: join(pagesDir, rel), isHtml: true });
        }
      }
    }
    cache?.entrypointsByDir?.set(config.entrypointsDir, entrypoints);
  }
  const extkitCtx: import("./types").ExtkitContext = {
    config,
    logger: createExtkitLogger(config),
  };
  await config.hooks["entrypoints:found"]?.(extkitCtx, entrypoints);
  if (config.filterEntrypoints && config.filterEntrypoints.length > 0) {
    const allowed = new Set(config.filterEntrypoints);
    entrypoints = entrypoints.filter((e) => allowed.has(e.name));
  }
  if (config.compileIgnore.length > 0) {
    const compileGlobs = config.compileIgnore.map((p) => new Bun.Glob(p));
    entrypoints = entrypoints.filter((e) => {
      const rel = relative(config.entrypointsDir, e.inputPath).replaceAll("\\", "/");
      return !compileGlobs.some((g) => g.match(rel));
    });
  }
  await config.hooks["entrypoints:resolved"]?.(extkitCtx, entrypoints);
  const caseMismatches = await findCaseMismatchImports(entrypoints.map((e) => e.inputPath));
  for (const cm of caseMismatches) {
    console.warn(
      `[extkit] Case mismatch in ${relative(config.rootDir, cm.file)}: "${cm.specifier}" does not match on-disk "${basename(cm.actualPath)}" (will fail on Linux CI).`,
    );
  }
  const discoverMs = Math.round((performance.now() - tDiscoverStart) * 100) / 100;

  if (entrypoints.length === 0) {
    throw new Error(`No entrypoints found in ${config.entrypointsDir}`);
  }

  await config.hooks["build:before"]?.(config, extkitCtx);

  const finalOutDir = config.outDir;
  assertSafeOutDir(finalOutDir, config.rootDir, config.srcDir);

  return withOutDirLock(finalOutDir, async () => {
    const stageDir = `${finalOutDir}.__extkit_stage_${process.pid}_${Date.now()}`;
    await mkdir(dirname(finalOutDir), { recursive: true });
    await rm(stageDir, { recursive: true, force: true });
    await mkdir(stageDir, { recursive: true });
    config = { ...config, outDir: stageDir };
    try {

  const emittedOutputs: string[] = [];
  const UI_KINDS = new Set(["popup", "options", "sidepanel", "newtab", "devtools", "sandbox", "offscreen"]);
  const bgEntries: typeof entrypoints = [];
  const unlistedJsEntries: typeof entrypoints = [];
  const htmlEntries: typeof entrypoints = [];
  const zeroHtmlEntries: typeof entrypoints = [];
  const contentEntries: typeof entrypoints = [];
  const dnrEntries: typeof entrypoints = [];
  for (const e of entrypoints) {
    if (e.kind === "background") bgEntries.push(e);
    else if (e.kind === "content") contentEntries.push(e);
    else if (e.kind === "dnr") dnrEntries.push(e);
    else if (e.kind === "unlisted" && !e.isHtml) unlistedJsEntries.push(e);
    else if (e.isHtml) htmlEntries.push(e);
    else if (UI_KINDS.has(e.kind)) zeroHtmlEntries.push(e);
  }

  let backgroundFile: string | undefined;
  let hasWasm = false;
  const htmlFiles: ManifestBuildInputs["htmlFiles"] = {};
  const unlistedHtmlFiles: string[] = [];
  const unlistedJsFiles: string[] = [];
  let contentOutputs: BuiltContentOutput[] = [];
  const pluginReport: BuildPluginPassReport[] = [];
  let passesMs = 0;
  const passTimings: Record<string, number> = {};
  const skippedPasses: string[] = [];
  const crossBrowserKey = `${config.rootDir}|mv${config.manifestVersion}|${options.mode ?? "production"}|${config.minify}|${config.sourcemap}`;
  const passCache = cache ? (cache.passCache ??= new Map()) : undefined;
  const rawChangedList = options.changedFiles ?? (options.changedFile ? [options.changedFile] : []);
  const changedAbsList = rawChangedList.map((f) => resolve(config.rootDir, f));
  const canUsePassCache = Boolean(
    passCache &&
      changedAbsList.length > 0 &&
      !changedAbsList.some(isGlobalInvalidatorFile) &&
      existsSync(finalOutDir),
  );

  const tryRestorePass = async (passKey: string): Promise<CachedPassRecord | null> => {
    if (!canUsePassCache || !passCache || changedAbsList.length === 0) return null;
    const cached = passCache.get(passKey);
    if (!cached || changedAbsList.some((c) => cached.deps.has(c))) return null;
    for (const rel of cached.relOutputs) {
      if (!existsSync(join(finalOutDir, rel))) return null;
    }
    for (const rel of cached.relOutputs) {
      const dest = join(config.outDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(finalOutDir, rel), dest);
      emittedOutputs.push(dest);
    }
    if (cached.hasWasm) hasWasm = true;
    skippedPasses.push(passKey);
    passTimings[passKey] = 0;
    return cached;
  };

  if (config.bundler === "vite") {
    pluginReport.push({
      pass: "vite",
      backend: "vite",
      plugins: config.plugins.map((p) => p.name),
    });
    const viteOut = await buildWithViteFallback(config, entrypoints);
    emittedOutputs.push(...viteOut.emittedOutputs);
    backgroundFile = viteOut.backgroundFile;
    Object.assign(htmlFiles, viteOut.htmlFiles);
    unlistedHtmlFiles.push(...viteOut.unlistedHtmlFiles);
    unlistedJsFiles.push(...viteOut.unlistedJsFiles);
    contentOutputs = viteOut.contentOutputs;
    hasWasm = viteOut.hasWasm;
  } else {

  let autoTailwind: Awaited<ReturnType<typeof loadBunTailwindPlugin>>;
  if (cache?.tailwindPlugins?.has(config.rootDir)) {
    autoTailwind = cache.tailwindPlugins.get(config.rootDir);
  } else {
    autoTailwind = await loadBunTailwindPlugin(config.rootDir, config.alias);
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
  const jsxInJsPlugin: import("bun").BunPlugin = {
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
  const wxtModulesCompatPlugin: import("bun").BunPlugin = {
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
          return { contents: `export { i18n } from ${JSON.stringify(clientEntry)};\n`, loader: "ts" };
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
  const polyfillPlugins: import("bun").BunPlugin[] = config.polyfill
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
    createAliasPlugin(config.alias),
    createAutoImportsPlugin(),
    createJsoncPlugin(),
    createQueryImportsPlugin(workerEntries, config.rootDir, config.alias, scriptEntries),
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
  const buildMode = options.devReloadPort ? "development" : (options.mode ?? "production");
  const envObj = {
    BROWSER: config.browser,
    MANIFEST_VERSION: config.manifestVersion,
    MODE: buildMode,
    DEV: buildMode === "development",
    PROD: buildMode === "production",
  };
  const userDefine: Record<string, string> = {};
  for (const [k, v] of Object.entries(config.define ?? {})) {
    userDefine[k] = typeof v === "string" && (v === "true" || v === "false" || v === "null" || v.startsWith('"') || v.startsWith("{") || v.startsWith("["))
      ? v
      : JSON.stringify(v);
  }
  const envDefine: Record<string, string> = {
    "import.meta.env.BROWSER": JSON.stringify(envObj.BROWSER),
    "import.meta.env.MANIFEST_VERSION": JSON.stringify(envObj.MANIFEST_VERSION),
    "import.meta.env.MODE": JSON.stringify(envObj.MODE),
    "import.meta.env.DEV": JSON.stringify(envObj.DEV),
    "import.meta.env.PROD": JSON.stringify(envObj.PROD),
    "process.env.NODE_ENV": JSON.stringify(buildMode),
    ...collectPlasmoEnvDefines(config.rootDir),
    ...userDefine,
  };

  // Pass 1A / 1B / 2 / 3: Run independent Bun.build() passes in parallel
  const bgFormat = config.manifestVersion === 2 ? "iife" : "esm";
  const buildRootDir = existsSync(config.entrypointsDir) ? config.entrypointsDir : config.srcDir;

  const runBgPass = async () => {
    if (bgEntries.length === 0) return;
    const cached = await tryRestorePass("background");
    if (cached) {
      if (cached.backgroundRel) backgroundFile = join(config.outDir, cached.backgroundRel);
      return;
    }
    const t0 = performance.now();
    const deps = new Set<string>(bgEntries.map((e) => resolve(e.inputPath)));
    const passPlugins = [createDepTrackerPlugin(deps), ...bgPlugins];
    pluginReport.push({
      pass: "background",
      backend: "bun",
      plugins: bgPlugins.map((p) => p.name),
    });
    const bgRoot = bgEntries[0]!.inputPath.replaceAll("\\", "/").endsWith("/.extkit/background.ts")
      ? dirname(bgEntries[0]!.inputPath)
      : buildRootDir;
    const bgResult = await Bun.build({
      entrypoints: bgEntries.map((e) => e.inputPath),
      root: bgRoot,
      outdir: config.outDir,
      publicPath: "/",
      target: "browser",
      format: bgFormat,
      splitting: false,
      minify: config.minify,
      drop: config.dropConsole ? ["console"] : undefined,
      sourcemap: config.sourcemap,
      external: config.external,
      reactCompiler: config.reactCompiler,
      plugins: filterPluginsForFormat(passPlugins, bgFormat, "background"),
      naming: {
        entry: bgEntries.length === 1 ? "background.[ext]" : "[dir]/[name].[ext]",
        asset: "assets/[name]-[hash].[ext]",
      },
      define: {
        ...envDefine,
        "import.meta.env.ENTRYPOINT": JSON.stringify(bgEntries[0]?.name ?? "background"),
      },
    });

    if (!bgResult.success) {
      const details = formatBuildLogs(bgResult.logs);
      const hint =
        bgFormat === "iife"
          ? "\nNote: Chrome/Edge MV2 background scripts are classic IIFE scripts and cannot use top-level await."
          : "";
      throw new Error(`Background build failed:\n${details}${hint}`);
    }

    const bgJsOutputs: string[] = [];
    const relOutputs: string[] = [];
    let bgWasm = false;
    for (const out of bgResult.outputs) {
      emittedOutputs.push(out.path);
      relOutputs.push(relative(config.outDir, out.path).replaceAll("\\", "/"));
      if (out.path.endsWith(".wasm")) {
        hasWasm = true;
        bgWasm = true;
      }
      if (out.path.endsWith(".js")) bgJsOutputs.push(out.path);
      if (out.kind === "entry-point" && out.path.endsWith(".js")) {
        backgroundFile = out.path;
      }
    }
    if (bgFormat === "iife") {
      await sanitizeIifeImportMeta(bgJsOutputs, envObj);
    }
    passTimings["background"] = Math.round((performance.now() - t0) * 100) / 100;
    passCache?.set("background", {
      deps,
      relOutputs,
      backgroundRel: backgroundFile ? relative(config.outDir, backgroundFile).replaceAll("\\", "/") : undefined,
      hasWasm: bgWasm,
    });
  };

  const isWxtCompat =
    ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"].some((f) =>
      existsSync(join(config.rootDir, f)),
    );

  const htmlEntryByRelPath = new Map(
    htmlEntries.map((e) => [relative(buildRootDir, e.inputPath).replaceAll("\\", "/"), e]),
  );

  const runHtmlPass = async () => {
    if (htmlEntries.length === 0) return;
    let cached = await tryRestorePass("html");
    let sourceDir = finalOutDir;
    if (!cached && changedAbsList.length === 0 && cache?.crossBrowserHtml?.key === crossBrowserKey) {
      let hasBranching = cache.hasBrowserBranchingByDir?.get(config.srcDir);
      if (hasBranching === undefined) {
        hasBranching = await detectBrowserEnvBranching(config.srcDir);
        (cache.hasBrowserBranchingByDir ??= new Map()).set(config.srcDir, hasBranching);
      }
      if (!hasBranching) {
        const xb = cache.crossBrowserHtml;
        if (xb.record.relOutputs.every((rel) => existsSync(join(xb.outDir, rel)))) {
          for (const rel of xb.record.relOutputs) {
            const dest = join(config.outDir, rel);
            await mkdir(dirname(dest), { recursive: true });
            await copyFile(join(xb.outDir, rel), dest);
            emittedOutputs.push(dest);
          }
          cached = xb.record;
          sourceDir = xb.outDir;
          if (xb.record.hasWasm) hasWasm = true;
        }
      }
    }
    if (cached) {
      for (const [k, rel] of Object.entries(cached.htmlFiles ?? {})) {
        htmlFiles[k as keyof typeof htmlFiles] = join(config.outDir, rel);
      }
      for (const rel of cached.unlistedHtmlRels ?? []) {
        unlistedHtmlFiles.push(join(config.outDir, rel));
      }
      void sourceDir;
      return;
    }
    const t0 = performance.now();
    const deps = new Set<string>(htmlEntries.map((e) => resolve(e.inputPath)));
    pluginReport.push({
      pass: "html",
      backend: "bun",
      plugins: clientPlugins.map((p) => p.name),
    });
    const buildHtmlBatch = (entries: typeof htmlEntries) => {
      const allInBuildRoot = entries.every((e) =>
        resolve(e.inputPath).startsWith(resolve(buildRootDir)),
      );
      return Bun.build({
        entrypoints: entries.map((e) => e.inputPath),
        root: allInBuildRoot ? buildRootDir : config.rootDir,
        outdir: config.outDir,
        publicPath: "/",
        target: "browser",
        format: "esm",
        splitting: true,
        ...(options.devReloadPort ? {} : { minChunkSize: 16 * 1024 }),
        minify: config.minify,
        drop: config.dropConsole ? ["console"] : undefined,
        sourcemap: config.sourcemap,
        external: config.external,
        reactCompiler: config.reactCompiler,
        plugins: filterPluginsForFormat([createDepTrackerPlugin(deps), ...clientPlugins], "esm", "html"),
        naming: {
          entry: allInBuildRoot ? "[dir]/[name].[ext]" : "[name].[ext]",
          chunk: options.devReloadPort ? "chunks/[name].[ext]" : "chunks/[name]-[hash].[ext]",
          asset: options.devReloadPort ? "assets/[name].[ext]" : "assets/[name]-[hash].[ext]",
        },
        define: {
          ...envDefine,
          "import.meta.env.ENTRYPOINT": JSON.stringify(entries[0]?.name ?? "ui"),
        },
      });
    };

    let allOutputs: Bun.BuildArtifact[] = [];
    try {
      const result = await buildHtmlBatch(htmlEntries);
      if (!result.success) {
        throw new Error(`HTML UI build failed:\n${formatBuildLogs(result.logs)}`);
      }
      allOutputs = result.outputs;
    } catch (err) {
      const errList =
        err && typeof err === "object" && Array.isArray((err as { errors?: unknown[] }).errors)
          ? (err as { errors: unknown[] }).errors.map((e) => (e instanceof Error ? e.message : String(e))).join("\n")
          : String(err);
      if (htmlEntries.length > 1 && /Multiple files share the same output path/i.test(`${String(err)}\n${errList}`)) {
        for (const single of htmlEntries) {
          const singleRes = await buildHtmlBatch([single]);
          if (!singleRes.success) {
            throw new Error(`HTML UI build failed:\n${formatBuildLogs(singleRes.logs)}`);
          }
          allOutputs.push(...singleRes.outputs);
        }
      } else {
        throw err;
      }
    }

    for (const out of allOutputs) {
      if (out.path.endsWith(".wasm")) hasWasm = true;
      if (out.kind === "entry-point") {
        let finalPath = out.path;
        const norm = out.path.replaceAll("\\", "/");
        const base = basename(norm);
        const relOut = relative(config.outDir, out.path).replaceAll("\\", "/");
        const matchedEntry = htmlEntryByRelPath.get(relOut);
        const dirIndexMatch = isWxtCompat ? relOut.match(/^([^/]+)\/index\.html$/) : null;
        if (dirIndexMatch) {
          const flatPath = join(config.outDir, `${dirIndexMatch[1]}.html`);
          await Bun.write(flatPath, await out.text());
          await rm(out.path, { force: true });
          try {
            await rm(dirname(out.path));
          } catch {}
          finalPath = flatPath;
        }
        emittedOutputs.push(finalPath);
        if (
          matchedEntry &&
          (matchedEntry.kind === "popup" ||
            matchedEntry.kind === "options" ||
            matchedEntry.kind === "sidepanel" ||
            matchedEntry.kind === "newtab" ||
            matchedEntry.kind === "devtools" ||
            matchedEntry.kind === "sandbox" ||
            matchedEntry.kind === "offscreen")
        ) {
          htmlFiles[matchedEntry.kind] = finalPath;
        } else if (base === "popup.html" || norm.endsWith("/popup/index.html")) {
          htmlFiles.popup = finalPath;
        } else if (base === "options.html" || norm.endsWith("/options/index.html")) {
          htmlFiles.options = finalPath;
        } else if (base === "sidepanel.html" || norm.endsWith("/sidepanel/index.html")) {
          htmlFiles.sidepanel = finalPath;
        } else if (base === "newtab.html" || norm.endsWith("/newtab/index.html")) {
          htmlFiles.newtab = finalPath;
        } else if (base === "devtools.html" || norm.endsWith("/devtools/index.html")) {
          htmlFiles.devtools = finalPath;
        } else if (base === "sandbox.html" || norm.endsWith("/sandbox/index.html")) {
          htmlFiles.sandbox = finalPath;
        } else if (base === "offscreen.html" || norm.endsWith("/offscreen/index.html")) {
          htmlFiles.offscreen = finalPath;
        } else if (base.endsWith(".html")) {
          unlistedHtmlFiles.push(finalPath);
        }
      } else {
        emittedOutputs.push(out.path);
      }
    }
    passTimings["html"] = Math.round((performance.now() - t0) * 100) / 100;
    const htmlRelMap: Record<string, string> = {};
    for (const [k, abs] of Object.entries(htmlFiles)) {
      if (abs) htmlRelMap[k] = relative(config.outDir, abs).replaceAll("\\", "/");
    }
    passCache?.set("html", {
      deps,
      relOutputs: allOutputs.map((o) => relative(config.outDir, o.path).replaceAll("\\", "/")),
      htmlFiles: htmlRelMap,
      unlistedHtmlRels: unlistedHtmlFiles.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
      hasWasm: allOutputs.some((o) => o.path.endsWith(".wasm")),
    });
  };

  const runContentPass = async (entry: (typeof contentEntries)[number]): Promise<BuiltContentOutput> => {
    const passKey = `content:${entry.name}`;
    const effectiveWorld = config.manifestVersion === 2 ? undefined : entry.world;
    const isEsmContent = entry.format === "esm";
    if (effectiveWorld === "MAIN" && isEsmContent) {
      throw new Error(
        `Content script "${entry.name}" cannot combine format: "esm" with world: "MAIN" (page context lacks chrome.runtime.getURL). Use format: "iife" or registerMainWorldRpcRelay().`,
      );
    }
    const cached = await tryRestorePass(passKey);
    if (cached?.contentOutput) {
      return {
        entry,
        js: cached.contentOutput.jsRels.map((r) => join(config.outDir, r)),
        css: cached.contentOutput.cssRels.map((r) => join(config.outDir, r)),
        assets: cached.contentOutput.assetRels.map((r) => join(config.outDir, r)),
      };
    }
    const t0 = performance.now();
    const deps = new Set<string>([resolve(entry.inputPath)]);
    const contentOutDir = isEsmContent
      ? join(config.outDir, "content-scripts", "chunks")
      : join(config.outDir, "content-scripts");
    const usedPublicAssets = new Set<string>();
    const contentPassPlugins =
      effectiveWorld === "MAIN"
        ? mainWorldClientPlugins
        : [
            createExtensionAssetsPlugin(config.rootDir, usedPublicAssets),
            ...basePluginsNoAssets,
            createRpcPlugin("client"),
          ];
    pluginReport.push({
      pass: passKey,
      backend: "bun",
      plugins: contentPassPlugins.map((p) => p.name),
    });

    const result = await Bun.build({
      entrypoints: [entry.inputPath],
      outdir: contentOutDir,
      publicPath: isEsmContent ? "/content-scripts/chunks/" : "/content-scripts/",
      target: "browser",
      format: isEsmContent ? "esm" : "iife",
      splitting: false,
      minify: config.minify,
      drop: config.dropConsole ? ["console"] : undefined,
      sourcemap: config.sourcemap,
      external: config.external,
      reactCompiler: config.reactCompiler,
      plugins: filterPluginsForFormat(
        [createDepTrackerPlugin(deps), ...contentPassPlugins],
        isEsmContent ? "esm" : "iife",
        "content",
      ),
      naming: {
        entry: config.hashContentScripts ? `${entry.name}-[hash].[ext]` : `${entry.name}.[ext]`,
        asset: `${entry.name}-[name]-[hash].[ext]`,
      },
      define: {
        ...envDefine,
        "import.meta.env.ENTRYPOINT": JSON.stringify(entry.name),
      },
    });

    if (!result.success) {
      throw new Error(`Content script build (${entry.name}) failed:\n${formatBuildLogs(result.logs)}`);
    }

    const js: string[] = [];
    const css: string[] = [];
    const assets: string[] = [];
    const jsOutputs: string[] = [];
    for (const out of result.outputs) {
      emittedOutputs.push(out.path);
      if (out.path.endsWith(".wasm")) hasWasm = true;
      if (out.path.endsWith(".js")) {
        jsOutputs.push(out.path);
        if (isEsmContent) {
          assets.push(out.path);
        } else {
          js.push(out.path);
        }
      } else if (out.path.endsWith(".css")) {
        css.push(out.path);
      } else {
        assets.push(out.path);
      }
    }

    if (!isEsmContent) {
      await sanitizeIifeImportMeta(jsOutputs, envObj);
    }

    if (isEsmContent) {
      const loaderPath = join(config.outDir, "content-scripts", `${entry.name}.js`);
      const targetChunk = `content-scripts/chunks/${entry.name}.js`;
      await Bun.write(
        loaderPath,
        `(() => {\n  const api = globalThis.browser ?? globalThis.chrome;\n  import(api.runtime.getURL(${JSON.stringify(targetChunk)}));\n})();\n`,
      );
      emittedOutputs.push(loaderPath);
      js.push(loaderPath);
    }

    for (const rel of usedPublicAssets) {
      assets.push(join(config.outDir, rel));
    }

    passTimings[passKey] = Math.round((performance.now() - t0) * 100) / 100;
    const rels = [...js, ...css, ...assets]
      .filter((p) => p.startsWith(config.outDir))
      .map((p) => relative(config.outDir, p).replaceAll("\\", "/"));
    passCache?.set(passKey, {
      deps,
      relOutputs: rels,
      contentOutput: {
        jsRels: js.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
        cssRels: css.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
        assetRels: assets.map((p) => relative(config.outDir, p).replaceAll("\\", "/")),
      },
      hasWasm: result.outputs.some((o) => o.path.endsWith(".wasm")),
    });

    return { entry, js, css, assets };
  };

  const runUnlistedPass = async (entry: (typeof unlistedJsEntries)[number]) => {
    const res = await Bun.build({
      entrypoints: [entry.inputPath],
      outdir: config.outDir,
      publicPath: "/",
      target: "browser",
      format: "iife",
      splitting: false,
      minify: config.minify,
      drop: config.dropConsole ? ["console"] : undefined,
      sourcemap: config.sourcemap,
      external: config.external,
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
      emittedOutputs.push(out.path);
      if (out.path.endsWith(".wasm")) hasWasm = true;
      if (out.path.endsWith(".js")) {
        uJs.push(out.path);
        unlistedJsFiles.push(out.path);
      }
    }
    await sanitizeIifeImportMeta(uJs, envObj);
  };

  const runZeroHtmlPass = async () => {
    if (zeroHtmlEntries.length === 0) return;
    const zeroHtmlDir = join(config.rootDir, ".extkit", "zero-html");
    await mkdir(zeroHtmlDir, { recursive: true });
    const generatedHtmlPaths: string[] = [];

    for (const entry of zeroHtmlEntries) {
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
        mountCode = `import { mount } from "svelte";
import App from ${targetImport};
mount(App, { target: document.getElementById("app")! });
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
      ...(options.devReloadPort ? {} : { minChunkSize: 16 * 1024 }),
      minify: config.minify,
      drop: config.dropConsole ? ["console"] : undefined,
      sourcemap: config.sourcemap,
      external: config.external,
      reactCompiler: config.reactCompiler,
      plugins: filterPluginsForFormat(clientPlugins, "iife", "html"),
      naming: {
        entry: "[dir]/[name].[ext]",
        chunk: options.devReloadPort ? "chunks/[name].[ext]" : "chunks/[name]-[hash].[ext]",
        asset: options.devReloadPort ? "assets/[name].[ext]" : "assets/[name]-[hash].[ext]",
      },
      define: {
        ...envDefine,
        "import.meta.env.ENTRYPOINT": JSON.stringify(zeroHtmlEntries[0]?.name ?? "ui"),
      },
    });

    if (!result.success) {
      throw new Error(`Zero-HTML UI build failed:\n${formatBuildLogs(result.logs)}`);
    }

    for (const out of result.outputs) {
      emittedOutputs.push(out.path);
      if (out.path.endsWith(".wasm")) hasWasm = true;
      if (out.kind === "entry-point") {
        const base = basename(out.path.replaceAll("\\", "/"));
        const matched = zeroHtmlEntries.find((e) => `${e.kind}.html` === base);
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
          htmlFiles[matched.kind] = out.path;
        }
      }
    }
  };

  const tPassesStart = performance.now();
  const batchableIsolated: typeof contentEntries = [];
  const individualContent: typeof contentEntries = [];
  if (contentEntries.length > 1 && !canUsePassCache) {
    const seenStems = new Set<string>();
    for (const entry of contentEntries) {
      const effectiveWorld = config.manifestVersion === 2 ? undefined : entry.world;
      const stem = basename(entry.inputPath).replace(/\.[^.]+$/, "");
      const code = await Bun.file(entry.inputPath).text().catch(() => "");
      if (
        entry.format !== "esm" &&
        effectiveWorld !== "MAIN" &&
        stem !== "index" &&
        !seenStems.has(stem) &&
        !code.includes("import.meta.env.ENTRYPOINT")
      ) {
        seenStems.add(stem);
        batchableIsolated.push(entry);
      } else {
        individualContent.push(entry);
      }
    }
    if (batchableIsolated.length === 1) {
      individualContent.push(batchableIsolated.pop()!);
    }
  } else {
    individualContent.push(...contentEntries);
  }

  const runBatchedClassicContent = async (): Promise<BuiltContentOutput[]> => {
    if (batchableIsolated.length === 0) return [];
    const t0 = performance.now();
    const contentOutDir = join(config.outDir, "content-scripts");
    const sharedPublicAssets = new Set<string>();
    const batchPlugins = [
      createExtensionAssetsPlugin(config.rootDir, sharedPublicAssets),
      ...basePluginsNoAssets,
      createRpcPlugin("client"),
    ];
    pluginReport.push({
      pass: `content-batch(${batchableIsolated.length})`,
      backend: "bun",
      plugins: batchPlugins.map((p) => p.name),
    });
    const result = await Bun.build({
      entrypoints: batchableIsolated.map((e) => e.inputPath),
      outdir: contentOutDir,
      publicPath: "/content-scripts/",
      target: "browser",
      format: "iife",
      splitting: false,
      minify: config.minify,
      drop: config.dropConsole ? ["console"] : undefined,
      sourcemap: config.sourcemap,
      external: config.external,
      reactCompiler: config.reactCompiler,
      plugins: filterPluginsForFormat(batchPlugins, "iife", "content"),
      naming: {
        entry: "[name].[ext]",
        asset: "[name]-[hash].[ext]",
      },
      define: envDefine,
    });
    if (!result.success) {
      throw new Error(`Batched content script build failed:\n${formatBuildLogs(result.logs)}`);
    }
    const byStem = new Map(
      batchableIsolated.map((e) => [basename(e.inputPath).replace(/\.[^.]+$/, ""), e]),
    );
    const perEntry = new Map<string, BuiltContentOutput>();
    for (const e of batchableIsolated) {
      perEntry.set(e.name, { entry: e, js: [], css: [], assets: [] });
    }
    const jsOutputs: string[] = [];
    const sharedAssets: string[] = [];
    for (const out of result.outputs) {
      if (out.path.endsWith(".wasm")) hasWasm = true;
      const outBase = basename(out.path);
      if (out.path.endsWith(".js")) {
        const stem = outBase.replace(/\.js$/, "");
        const matched = byStem.get(stem);
        const finalPath = matched ? join(contentOutDir, `${matched.name}.js`) : out.path;
        if (matched && out.path !== finalPath) {
          await rename(out.path, finalPath);
        }
        emittedOutputs.push(finalPath);
        jsOutputs.push(finalPath);
        if (matched) perEntry.get(matched.name)!.js.push(finalPath);
      } else if (out.path.endsWith(".css")) {
        const stem = outBase.replace(/\.css$/, "");
        const matched = byStem.get(stem);
        const finalPath = matched ? join(contentOutDir, `${matched.name}.css`) : out.path;
        if (matched && out.path !== finalPath) {
          await rename(out.path, finalPath);
        }
        emittedOutputs.push(finalPath);
        if (matched) perEntry.get(matched.name)!.css.push(finalPath);
      } else {
        emittedOutputs.push(out.path);
        sharedAssets.push(out.path);
      }
    }
    await sanitizeIifeImportMeta(jsOutputs, envObj);
    for (const rel of sharedPublicAssets) {
      sharedAssets.push(join(config.outDir, rel));
    }
    if (sharedAssets.length > 0) {
      for (const item of perEntry.values()) item.assets.push(...sharedAssets);
    }
    passTimings[`content-batch(${batchableIsolated.length})`] = Math.round((performance.now() - t0) * 100) / 100;
    return [...perEntry.values()];
  };

  const [, , , parallelContent, batchedContent] = await Promise.all([
    runBgPass(),
    runHtmlPass(),
    runZeroHtmlPass(),
    Promise.all(individualContent.map(runContentPass)),
    runBatchedClassicContent(),
    Promise.all(unlistedJsEntries.map(runUnlistedPass)),
  ]);
  contentOutputs.push(...parallelContent, ...batchedContent);
  passesMs = Math.round((performance.now() - tPassesStart) * 100) / 100;

  // Pass 3B: Bundle collected ?worker entrypoints into workers/
  if (workerEntries.size > 0) {
    const workersDir = join(config.outDir, "workers");
    await mkdir(workersDir, { recursive: true });
    for (const [workerInput, outName] of workerEntries.entries()) {
      const wRes = await Bun.build({
        entrypoints: [workerInput],
        outdir: workersDir,
        target: "browser",
        format: "iife",
        splitting: false,
        plugins: filterPluginsForFormat(
          basePlugins.filter((p) => p.name !== "extkit-query-imports"),
          "iife",
          "worker",
        ),
        naming: { entry: outName },
      });
      if (!wRes.success) {
        throw new Error(`Worker build (${workerInput}) failed:\n${formatBuildLogs(wRes.logs)}`);
      }
      for (const out of wRes.outputs) {
        emittedOutputs.push(out.path);
        if (out.path.endsWith(".wasm")) hasWasm = true;
      }
    }
  }

  // Pass 3C: Bundle collected ?script / ?script&module entrypoints into content-scripts/
  if (scriptEntries.size > 0) {
    const scriptsDir = join(config.outDir, "content-scripts");
    await mkdir(scriptsDir, { recursive: true });
    for (const [scriptInput, meta] of scriptEntries.entries()) {
      const scriptFormat: "esm" | "iife" = meta.isModule ? "esm" : "iife";
      const sRes = await Bun.build({
        entrypoints: [scriptInput],
        outdir: scriptsDir,
        publicPath: meta.isModule ? "/content-scripts/chunks/" : "/content-scripts/",
        target: "browser",
        format: scriptFormat,
        splitting: false,
        minify: config.minify,
        drop: config.dropConsole ? ["console"] : undefined,
        sourcemap: config.sourcemap,
        external: config.external,
        reactCompiler: config.reactCompiler,
        plugins: filterPluginsForFormat(
          basePlugins.filter((p) => p.name !== "extkit-query-imports"),
          scriptFormat,
          "script",
        ),
        naming: { entry: meta.outName },
        define: envDefine,
      });
      if (!sRes.success) {
        throw new Error(`Dynamic script build (${scriptInput}) failed:\n${formatBuildLogs(sRes.logs)}`);
      }
      for (const out of sRes.outputs) {
        emittedOutputs.push(out.path);
        if (out.path.endsWith(".wasm")) hasWasm = true;
      }
    }
  }
  }

  // Pass 4: Compile typed DNR rulesets (*.dnr.ts) into static JSON rulesets
  const dnrRuleResources: Array<{ id: string; enabled: boolean; path: string }> = [];
  if (dnrEntries.length > 0) {
    const rulesDir = join(config.outDir, "rules");
    await mkdir(rulesDir, { recursive: true });
    for (const entry of dnrEntries) {
      const mod = await import(`${entry.inputPath}?t=${Date.now()}`);
      const rules = mod.default ?? mod.rules ?? [];
      const relPath = `rules/${entry.name}.json`;
      const absPath = join(config.outDir, relPath);
      await Bun.write(absPath, JSON.stringify(rules, null, 2) + "\n");
      emittedOutputs.push(absPath);
      dnrRuleResources.push({ id: entry.name, enabled: true, path: relPath });
    }
  }

  if (backgroundFile && options.devReloadPort && !skippedPasses.includes("background")) {
    const existing = await Bun.file(backgroundFile).text();
    await Bun.write(backgroundFile, existing + createDevReloadSnippet(options.devReloadPort));
  }

  if (backgroundFile && options.devControlUrl && !skippedPasses.includes("background")) {
    const existing = await Bun.file(backgroundFile).text();
    await Bun.write(backgroundFile, existing + createDevControlSnippet(options.devControlUrl));
  }

  if (options.devReloadPort) {
    const reloadScriptPath = join(config.outDir, "__extkit_reload.js");
    await Bun.write(
      reloadScriptPath,
      `try {
  const HMR_KEY = "__extkit_hmr_state:" + location.pathname;
  const hmrAcceptors = [];
  const hmrDisposers = [];
  const hmrData = {};
  window.__extkitHmr = {
    data: hmrData,
    accept(cb) { if (typeof cb === "function") hmrAcceptors.push(cb); },
    dispose(cb) { if (typeof cb === "function") hmrDisposers.push(cb); },
  };
  const saveUiState = () => {
    try {
      for (const fn of hmrDisposers) fn(hmrData);
      const fields = [];
      document.querySelectorAll("input, textarea, select").forEach((el, idx) => {
        const key = el.id || el.name || ("idx:" + idx);
        if (el.type === "checkbox" || el.type === "radio") fields.push([key, "checked", el.checked]);
        else fields.push([key, "value", el.value]);
      });
      sessionStorage.setItem(HMR_KEY, JSON.stringify({ x: window.scrollX, y: window.scrollY, fields, data: hmrData }));
    } catch {}
  };
  const restoreUiState = () => {
    try {
      const raw = sessionStorage.getItem(HMR_KEY);
      if (!raw) return;
      sessionStorage.removeItem(HMR_KEY);
      const snap = JSON.parse(raw);
      if (snap?.data) Object.assign(hmrData, snap.data);
      const all = Array.from(document.querySelectorAll("input, textarea, select"));
      for (const [key, prop, val] of snap?.fields || []) {
        const el = key.startsWith("idx:") ? all[Number(key.slice(4))] : (document.getElementById(key) || document.getElementsByName(key)[0]);
        if (el && prop in el) el[prop] = val;
      }
      if (typeof snap?.x === "number" || typeof snap?.y === "number") {
        window.scrollTo(snap.x || 0, snap.y || 0);
      }
    } catch {}
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", restoreUiState);
  else restoreUiState();

  const ws = new WebSocket("ws://127.0.0.1:${options.devReloadPort}/__extkit_reload");
  ws.onmessage = async (e) => {
    if (e.data === "reload") { saveUiState(); location.reload(); return; }
    try {
      const msg = JSON.parse(String(e.data));
      if (msg?.type === "css-swap") {
        for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
          const href = link.getAttribute("href");
          if (href) link.setAttribute("href", href.split("?")[0] + "?t=" + Date.now());
        }
        return;
      }
      if (msg?.type === "page-hmr" || msg?.type === "reload") {
        if (hmrAcceptors.length > 0) {
          for (const fn of hmrDisposers) fn(hmrData);
          const scripts = Array.from(document.querySelectorAll('script[type="module"][src]')).filter((s) => !s.src.includes("__extkit_reload"));
          for (const s of scripts) {
            const base = s.getAttribute("src").split("?")[0];
            await import(base + "?t=" + Date.now());
          }
          for (const fn of hmrAcceptors) await fn(hmrData);
          return;
        }
        saveUiState();
        location.reload();
      }
    } catch {}
  };
} catch {}\n`,
    );
    emittedOutputs.push(reloadScriptPath);

    const uiReloadTag = `<script src="/__extkit_reload.js"></script>`;
    await Promise.all(
      [...Object.values(htmlFiles), ...unlistedHtmlFiles].map(async (htmlPath) => {
        if (!htmlPath) return;
        const html = await Bun.file(htmlPath).text();
        if (!html.includes("__extkit_reload.js")) {
          await Bun.write(htmlPath, html.replace("</body>", `${uiReloadTag}</body>`));
        }
      }),
    );
  }

  const tAssetsStart = performance.now();
  const prePublicSet = new Set(emittedOutputs.map((p) => relative(config.outDir, p).replaceAll("\\", "/")));
  const [staticAssets, icons, pkgMeta] = await Promise.all([
    copyStaticAssets(
      config.srcDir,
      config.outDir,
      config.rootDir,
      config.i18n?.localesDir,
      config.copyIgnore,
      config.i18n?.pruneUnused ?? false,
      config.publicDir,
    ),
    generateIcons(config.srcDir, config.outDir),
    readPackageMeta(config.rootDir),
  ]);
  const assetsAndIconsMs = Math.round((performance.now() - tAssetsStart) * 100) / 100;
  for (const copied of staticAssets.copiedFiles) {
    const rel = relative(config.outDir, copied).replaceAll("\\", "/");
    if (prePublicSet.has(rel)) {
      console.warn(`[extkit] Warning: public/ asset "${rel}" overwrote an emitted build output.`);
    }
  }
  emittedOutputs.push(...staticAssets.copiedFiles);
  await config.hooks["build:publicAssets"]?.(extkitCtx, staticAssets.copiedFiles);
  if (icons) {
    for (const rel of Object.values(icons)) {
      emittedOutputs.push(join(config.outDir, rel));
    }
  }
  const devKey = options.devReloadPort && !config.manifest.key
    ? await ensureDevExtensionKey(config.rootDir)
    : undefined;
  const tManifestStart = performance.now();
  const manifest = generateManifest({
    config,
    backgroundFile,
    htmlFiles,
    unlistedHtmlFiles,
    unlistedJsFiles,
    contentOutputs,
    icons,
    defaultLocale: staticAssets.defaultLocale,
    hasWasm,
    isDev: Boolean(options.devReloadPort),
    devKey,
    dnrRuleResources,
    pkgMeta,
  });

  await config.hooks["build:manifestGenerated"]?.(manifest, config, extkitCtx);

  const stagedManifestPath = join(stageDir, "manifest.json");
  await Bun.write(stagedManifestPath, JSON.stringify(manifest, null, 2) + "\n");
  emittedOutputs.push(stagedManifestPath);
  const manifestMs = Math.round((performance.now() - tManifestStart) * 100) / 100;

  const stagedOutputs = [...new Set(emittedOutputs)];
  if (config.manifestVersion === 3 && config.minify) {
    const cssFiles = stagedOutputs.filter((p) => p.endsWith(".css"));
    const lcss = (() => {
      try {
        const req = createRequire(join(config.rootDir, "package.json"));
        return req("lightningcss") as {
          transform?: (opts: { filename: string; code: Uint8Array; minify?: boolean }) => { code: Uint8Array };
        };
      } catch {
        return undefined;
      }
    })();
    await Promise.all(
      cssFiles.map(async (cssPath) => {
        const raw = await Bun.file(cssPath).text();
        let next = compactDirCssSelectors(raw);
        if (lcss?.transform) {
          try {
            const transformed = Buffer.from(
              lcss.transform({
                filename: cssPath,
                code: Buffer.from(next, "utf8"),
                minify: true,
              }).code,
            ).toString("utf8");
            if (transformed.length < next.length) {
              next = transformed;
            }
          } catch {}
        }
        if (next !== raw) await Bun.write(cssPath, next);
      }),
    );
    const sharedCss = await deduplicateSharedCssChunks(cssFiles, stageDir);
    if (sharedCss && !stagedOutputs.includes(sharedCss)) {
      stagedOutputs.push(sharedCss);
    }
  }
  const budgets = config.performance?.budgets;
  if (budgets && !options.devReloadPort) {
    const ignoreGlobs = (budgets.ignore ?? []).map((p) => new Bun.Glob(p));
    const totals: Record<"background" | "content-script" | "page" | "wasm" | "total", number> = {
      background: 0,
      "content-script": 0,
      page: 0,
      wasm: 0,
      total: 0,
    };
    for (const outPath of stagedOutputs) {
      const rel = relative(stageDir, outPath).replaceAll("\\", "/");
      if (ignoreGlobs.some((g) => g.match(rel))) continue;
      const bytes = Bun.file(outPath).size;
      totals.total += bytes;
      if (rel === "background.js" || rel.startsWith("background/")) totals.background += bytes;
      else if (rel.endsWith(".wasm")) totals.wasm += bytes;
      else if (rel.startsWith("content-scripts/")) totals["content-script"] += bytes;
      else if (rel.endsWith(".html") || rel.startsWith("chunks/")) totals.page += bytes;
    }
    const violations: string[] = [];
    for (const cat of ["background", "content-script", "page", "wasm", "total"] as const) {
      const limit = budgets[cat];
      if (typeof limit === "number" && totals[cat] > limit) {
        violations.push(`${cat}: ${totals[cat]} B exceeds budget ${limit} B`);
      }
    }
    if (violations.length > 0) {
      const msg = `[extkit] Performance budget exceeded:\n  - ${violations.join("\n  - ")}`;
      if (budgets.onExceed === "error") throw new Error(msg);
      console.warn(msg);
    }
  }

  const tSwapStart = performance.now();
  await swapStagedOutDir(stageDir, finalOutDir);
  const swapMs = Math.round((performance.now() - tSwapStart) * 100) / 100;
  const htmlRec = passCache?.get("html");
  if (cache && htmlRec && cache.crossBrowserHtml?.key !== crossBrowserKey) {
    cache.crossBrowserHtml = { key: crossBrowserKey, outDir: finalOutDir, record: htmlRec };
  }
  config = { ...config, outDir: finalOutDir };
  const finalOutputs = stagedOutputs.map((p) =>
    p.startsWith(stageDir) ? finalOutDir + p.slice(stageDir.length) : p,
  );
  const manifestPath = join(finalOutDir, "manifest.json");

  const permissionSources = explainManifestPermissions(manifest, {
    configPermissions: Array.isArray(config.manifest.permissions)
      ? (config.manifest.permissions as string[])
      : [],
    hasSidepanel: Boolean(htmlFiles.sidepanel),
    hasOffscreen: Boolean(htmlFiles.offscreen),
    hasDnr: dnrRuleResources.length > 0,
    isDevContent: Boolean(options.devReloadPort) && contentOutputs.length > 0,
  });

  const buildResult: BuildResult = {
    browser: config.browser,
    outDir: finalOutDir,
    manifestPath,
    entrypoints,
    outputs: finalOutputs,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    pluginReport,
    permissionSources,
    stageTimings: {
      configMs,
      discoverMs,
      passesMs: config.bundler === "vite" ? 0 : passesMs,
      assetsAndIconsMs,
      manifestMs,
      swapMs,
      passes: passTimings,
      skippedPasses,
    },
  };

  await config.hooks["build:done"]?.(buildResult, extkitCtx);

  return buildResult;
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

/**
 * Builds an extension across a multi-target matrix (`targets` such as
 * `["chrome-mv3", "firefox-mv2", "edge-mv3"]`) from `options.targets` or `config.targets`,
 * sharing a `BuildSessionCache` across targets.
 */
export async function buildTargets(
  rootDir = process.cwd(),
  options: BuildOptions & { targets?: string[] } = {},
): Promise<BuildResult[]> {
  const cfg = await loadConfig(rootDir, {
    browser: options.browser,
    vendorVersion: options.vendorVersion,
    manifestVersion: options.manifestVersion,
    mode: options.mode,
  });
  const specs = options.targets && options.targets.length > 0 ? options.targets : cfg.targets;
  const sessionCache: BuildSessionCache = options.sessionCache ?? {
    entrypointsByDir: new Map(),
    tailwindPlugins: new Map(),
    autoFrameworks: new Map(),
  };

  if (!specs || specs.length === 0) {
    return [await buildExtension(rootDir, { ...options, sessionCache })];
  }

  const results: BuildResult[] = [];
  for (const spec of specs) {
    const parsed = parsePlasmoTargetSpec(spec);
    if (!parsed) {
      throw new Error(
        `Invalid target "${spec}". Expected e.g. "chrome-mv3", "firefox-mv2", "edge-mv3", "safari-mv3", "opera-mv3".`,
      );
    }
    results.push(
      await buildExtension(rootDir, {
        ...options,
        browser: parsed.browser,
        manifestVersion: parsed.manifestVersion ?? options.manifestVersion,
        sessionCache,
      }),
    );
  }
  return results;
}
