import { existsSync, readdirSync, readFileSync } from "node:fs";
import { scanSorted } from "../util/sorted-fs";
import { ensureExtkitDependency, rewritePlasmoScripts } from "../migrate/migrate-package";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { resolveRuntimeModule } from "../util/runtime-resolve";
import type { BrowserTarget, DiscoveredEntrypoint, EntrypointKind, ManifestVersion } from "../types";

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

interface PackageJsonLike {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  targets?: unknown;
  plasmo?: { targets?: unknown };
  [key: string]: unknown;
}

function readPackageJsonSync(rootDir: string): PackageJsonLike | undefined {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as PackageJsonLike;
  } catch {
    return undefined;
  }
}

/**
 * Returns a diagnostic warning if a Plasmo project contains a `.parcelrc` file
 * whose custom transformers/optimizers are not executed by Extkit.
 */
export function detectPlasmoParcelrcWarning(rootDir: string): string | undefined {
  const parcelrcPath = join(resolve(rootDir), ".parcelrc");
  if (!existsSync(parcelrcPath)) return undefined;
  return (
    `[extkit/plasmo] Detected ".parcelrc" at ${parcelrcPath}. Custom Parcel transformers/optimizers ` +
    `are ignored by ExtKit; port custom transforms to extkit.config.ts plugins.`
  );
}

/**
 * Returns diagnostic warnings for niche Plasmo features (`puro`, `next` new-tab)
 * that require manual migration or explicit plugin configuration.
 */
export function detectPlasmoFeatureWarnings(rootDir: string): string[] {
  const warnings: string[] = [];
  const parcel = detectPlasmoParcelrcWarning(rootDir);
  if (parcel) warnings.push(parcel);
  const pkg = readPackageJsonSync(rootDir);
  const allDeps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  if ("puro" in allDeps) {
    warnings.push(
      '[extkit/plasmo] Detected "puro" dependency. Remote-code encapsulation is unsupported in MV3 stores and ignored by ExtKit.',
    );
  }
  if ("next" in allDeps && existsSync(join(resolve(rootDir), "next.config.js"))) {
    warnings.push(
      '[extkit/plasmo] Detected Next.js setup (`next` + `next.config.js`). Convert `newtab.tsx` to a standard SPA entrypoint for ExtKit.',
    );
  }
  warnings.push(...detectUnsupportedPlasmoSchemes(rootDir));
  return warnings;
}

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const SKIPPED_DIRS = new Set(["node_modules", "build", "dist", ".plasmo", ".extkit", ".git"]);

/**
 * The project's own source files (not dependencies or build output), as `[relative path, text]`. Walks the folders
 * itself so it never enters `node_modules`, which a glob would read through.
 */
function* projectSources(rootDir: string, dir = resolve(rootDir), prefix = ""): Generator<[string, string]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* projectSources(rootDir, join(dir, entry.name), `${prefix}${entry.name}/`);
    } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
      try {
        yield [`${prefix}${entry.name}`, readFileSync(join(dir, entry.name), "utf8")];
      } catch {
        continue;
      }
    }
  }
}

/** Import schemes that only Plasmo's bundler understands and extkit does not replace: one warning per scheme. */
function detectUnsupportedPlasmoSchemes(rootDir: string): string[] {
  const found = new Map<string, string>();
  for (const [rel, text] of projectSources(rootDir)) {
    for (const scheme of ["raw-env", "react"]) {
      if (!found.has(scheme) && new RegExp(`from\\s+["']${scheme}:`).test(text)) found.set(scheme, rel.replaceAll("\\", "/"));
    }
  }
  const out: string[] = [];
  const raw = found.get("raw-env");
  if (raw) {
    out.push(
      `[extkit/plasmo] \`raw-env:\` imports (in ${raw}) are not supported: Plasmo fills \${ENV} placeholders in the file at build time. Import the file with \`?raw\` and replace the values yourself, or use \`import.meta.env\`.`,
    );
  }
  const react = found.get("react");
  if (react) {
    out.push(
      `[extkit/plasmo] \`react:\` imports (in ${react}) are not supported: Plasmo turns an SVG into a React component. Use an SVG plugin, or import the file as a URL and render it with <img>.`,
    );
  }
  return out;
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
    } catch { /* ignore */ }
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
export function readPlasmoPackageManifest(rootDir: string, options: { keepEnv?: boolean } = {}): Record<string, unknown> {
  const pkg = readPackageJsonSync(rootDir);
  if (!pkg) return {};
  const envMap = loadPlasmoEnvMap(rootDir);
  const rawManifest =
    pkg.manifest && typeof pkg.manifest === "object" ? { ...pkg.manifest } : {};
  // `keepEnv` leaves `$NAME` in the strings, for a config file that reads them when it is built.
  const m = (options.keepEnv ? rawManifest : (interpolateManifestEnv(rawManifest, envMap) ?? {})) as Record<string, unknown>;
  if (!m.name && (pkg.displayName || pkg.name)) m.name = pkg.displayName ?? pkg.name;
  if (!m.version && pkg.version) m.version = pkg.version;
  if (!m.description && pkg.description) m.description = pkg.description;
  // Plasmo adds the `storage` permission when the project depends on its storage package.
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) } as Record<string, unknown>;
  if ("@plasmohq/storage" in deps) {
    const permissions = Array.isArray(m.permissions) ? (m.permissions as unknown[]) : [];
    if (!permissions.includes("storage")) m.permissions = [...permissions, "storage"];
  }
  // Plasmo adds `scripting` too; extkit only needs it when the code calls the API (its own MAIN-world scripts are static).
  if (!(Array.isArray(m.permissions) && (m.permissions as unknown[]).includes("scripting"))) {
    for (const [, text] of projectSources(rootDir)) {
      if (/\b(?:chrome|browser)\.scripting\b/.test(text)) {
        m.permissions = [...(Array.isArray(m.permissions) ? (m.permissions as unknown[]) : []), "scripting"];
        break;
      }
    }
  }
  // Plasmo writes the package's author into the manifest ("Name <email>" as it appears in package.json).
  if (!m.author) {
    const author = pkg.author as unknown;
    if (typeof author === "string" && author) m.author = author;
    else if (author && typeof author === "object" && typeof (author as { name?: unknown | undefined }).name === "string") {
      const { name, email } = author as { name: string; email?: unknown };
      m.author = typeof email === "string" && email ? `${name} <${email}>` : name;
    }
  }
  // Plasmo also copies package.json `homepage` to `homepage_url`.
  if (!m.homepage_url && typeof pkg.homepage === "string" && pkg.homepage) {
    m.homepage_url = pkg.homepage;
  }
  return m;
}

const VALID_BROWSERS = new Set<BrowserTarget>([
  "chrome",
  "firefox",
  "firefox-android",
  "safari",
  "edge",
  "opera",
]);

/**
 * Parses a Plasmo target specifier such as `"chrome-mv3"`, `"firefox-mv2"`,
 * `"firefox-android-mv3"`, or `"edge"` into `{ browser, manifestVersion }`.
 */
export function parsePlasmoTargetSpec(
  target: string,
): { browser: BrowserTarget; manifestVersion?: ManifestVersion } | undefined {
  const norm = target.trim().toLowerCase();
  if (!norm) return undefined;
  const mvMatch = norm.match(/^(.+)-mv(2|3)$/);
  if (mvMatch) {
    const browserRaw = mvMatch[1]! as BrowserTarget;
    const mv = Number(mvMatch[2]) as ManifestVersion;
    if (!VALID_BROWSERS.has(browserRaw)) return undefined;
    return { browser: browserRaw, manifestVersion: mv };
  }
  if (VALID_BROWSERS.has(norm as BrowserTarget)) {
    return { browser: norm as BrowserTarget };
  }
  return undefined;
}

/**
 * Reads Plasmo's `package.json#targets` (or `package.json#plasmo.targets`), if declared.
 */
export function readPlasmoTargets(rootDir: string): string[] | undefined {
  const pkg = readPackageJsonSync(rootDir);
  if (!pkg) return undefined;
  const raw = pkg.targets ?? pkg.plasmo?.targets;
  if (Array.isArray(raw)) {
    const list = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0 && Boolean(parsePlasmoTargetSpec(v)));
    return list.length > 0 ? list : undefined;
  }
  if (raw && typeof raw === "object") {
    const list = Object.keys(raw).filter((k) => k.trim().length > 0 && Boolean(parsePlasmoTargetSpec(k)));
    return list.length > 0 ? list : undefined;
  }
  return undefined;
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

/** The few ESTree fields read from oxc's AST. `value` is a child node on a Property and a primitive on a Literal. */
interface AstNode {
  type?: string;
  name?: string | undefined;
  value?: unknown;
  key?: AstNode;
  init?: AstNode | undefined;
  id?: AstNode | undefined;
  declaration?: AstNode;
  declarations?: AstNode[];
  properties?: AstNode[] | undefined;
  elements?: Array<AstNode | null>;
}

const isStringLiteral = (e: AstNode | null): e is AstNode & { value: string } =>
  e?.type === "Literal" && typeof e.value === "string";

async function extractPlasmoContentConfig(filePath: string): Promise<Partial<DiscoveredEntrypoint>> {
  const code = readFileSync(filePath, "utf8");
  const isComponent = /\.(vue|svelte)$/.test(filePath);
  try {
    // A component file is not JavaScript: the parser would not fail, it would just see nothing.
    if (isComponent) throw new Error("component");
    const { parseSync } = await import("oxc-parser");
    const parsed = parseSync(filePath, code);
    const meta: Partial<DiscoveredEntrypoint> = {};
    for (const stmt of parsed.program.body as unknown as AstNode[]) {
      if (stmt.type !== "ExportNamedDeclaration" || stmt.declaration?.type !== "VariableDeclaration") {
        continue;
      }
      for (const decl of stmt.declaration.declarations ?? []) {
        if (decl.id?.name !== "config" || decl.init?.type !== "ObjectExpression") continue;
        for (const prop of decl.init.properties ?? []) {
          if (prop.type !== "Property" || prop.key?.type !== "Identifier") continue;
          const k = prop.key.name as string;
          const val = prop.value as AstNode | undefined;
          if (k === "matches" && val?.type === "ArrayExpression") {
            meta.matches = (val.elements ?? [])
              .filter(isStringLiteral)
              .map((e) => e.value);
          } else if (k === "exclude_matches" && val?.type === "ArrayExpression") {
            meta.excludeMatches = (val.elements ?? [])
              .filter(isStringLiteral)
              .map((e) => e.value);
          } else if (k === "run_at" && val?.type === "Literal") {
            meta.runAt = val.value as DiscoveredEntrypoint["runAt"];
          } else if (k === "all_frames" && val?.type === "Literal") {
            meta.allFrames = Boolean(val.value);
          } else if (k === "world" && val?.type === "Literal") {
            meta.world = val.value as DiscoveredEntrypoint["world"];
          }
        }
      }
    }
    return meta;
  } catch {
    // Vue and Svelte components are not plain JavaScript, so they are read with a pattern; `config: PlasmoCSConfig = {` is typed.
    const m = code.match(/export\s+const\s+config\s*(?::[^=]+)?=\s*\{[\s\S]*?matches\s*:\s*\[([^\]]*)\]/);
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
    "content.{tsx,jsx,ts,js}",
    "contents/*.{tsx,jsx,ts,js,vue,svelte}",
    "contents/*/index.{tsx,jsx,ts,js,vue,svelte}",
    "tabs/*.{tsx,jsx,ts,js,html}",
    "tabs/*/index.{tsx,jsx,ts,js,html}",
    "sandboxes/*.{tsx,jsx,ts,js,html}",
  ];

  const seen = new Set<string>();
  const discovered: DiscoveredEntrypoint[] = [];

  for (const base of searchBases) {
    for (const pattern of patterns) {
      const glob = new Bun.Glob(pattern);
      // The file system decides the order a glob lists files in, and `seen` keeps the first of two files for one
      // entrypoint (`tabs/x.html` and `tabs/x.tsx`). Sort, with scripts before HTML, so every platform picks the same.
      const found = (await scanSorted(glob, { cwd: base, onlyFiles: true })).sort(
        (x, y) => Number(x.endsWith(".html")) - Number(y.endsWith(".html")) || (x < y ? -1 : x > y ? 1 : 0),
      );
      for (const rel of found) {
        const norm = rel.replaceAll("\\", "/");
        if (norm.includes("node_modules/")) continue;
        if (/\.(?:test|spec|stories)\.[cm]?[jt]sx?$/i.test(norm) || norm.endsWith(".d.ts")) continue;
        const inputPath = join(base, rel);
        const isHtml = inputPath.endsWith(".html");
        const file = basename(norm);

        let kind: EntrypointKind;
        let name: string;
        if (norm.startsWith("background")) {
          kind = "background";
          name = "background";
        } else if (norm.startsWith("contents/") || /^content\.[^/]+$/.test(norm)) {
          // `content.tsx` next to `popup.tsx` is Plasmo's single-file form of `contents/content.tsx`.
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
          const framework = inputPath.endsWith(".vue") ? "vue" : inputPath.endsWith(".svelte") ? "svelte" : undefined;
          if (framework && options.writeAutoBg !== false) {
            // A Vue or Svelte component is not a content script by itself; mount it from a generated one.
            const dir = join(absRoot, ".extkit", "plasmo-content");
            await mkdir(dir, { recursive: true });
            const wrapperPath = join(dir, `${name}.content.ts`);
            let relComponent = relative(dir, inputPath).replaceAll("\\", "/");
            if (!relComponent.startsWith(".")) relComponent = `./${relComponent}`;
            await writeFile(
              wrapperPath,
              wrapPlasmoFrameworkCsui(framework, relComponent, JSON.stringify(resolveRuntimeModule("client")), entry),
              "utf8",
            );
            entry.inputPath = wrapperPath;
          }
        }
        discovered.push(entry);
      }
    }
  }
  if (!seen.has("background:background") && options.writeAutoBg !== false) {
    const msgHandlers = await findPlasmoMessageHandlers(absRoot);
    const portHandlers = await findPlasmoPortHandlers(absRoot);
    if (msgHandlers.length > 0 || portHandlers.length > 0) {
      const autoBgDir = join(absRoot, ".extkit");
      const autoBgPath = join(autoBgDir, "background.ts");
      await mkdir(autoBgDir, { recursive: true });
      await writeFile(autoBgPath, generatePlasmoMessagesBridgeCode(msgHandlers, portHandlers), "utf8");
      discovered.push({ kind: "background", name: "background", inputPath: autoBgPath, isHtml: false });
    }
  }
  return discovered;
}

async function findPlasmoSubdirHandlers(
  rootDir: string,
  subdir: "messages" | "ports",
): Promise<Array<{ name: string; filePath: string }>> {
  const handlers: Array<{ name: string; filePath: string }> = [];
  const seen = new Set<string>();
  const bases = existsSync(join(rootDir, "src")) ? [join(rootDir, "src"), rootDir] : [rootDir];
  for (const base of bases) {
    const dir = join(base, "background", subdir);
    if (!existsSync(dir)) continue;
    const glob = new Bun.Glob("*.{ts,js,mts,mjs}");
    for (const rel of await scanSorted(glob, { cwd: dir, onlyFiles: true })) {
      const name = basename(rel).replace(/\.[^.]+$/, "");
      if (seen.has(name)) continue;
      seen.add(name);
      handlers.push({ name, filePath: join(dir, rel) });
    }
  }
  return handlers;
}

function findPlasmoMessageHandlers(rootDir: string): Promise<Array<{ name: string; filePath: string }>> {
  return findPlasmoSubdirHandlers(rootDir, "messages");
}

function findPlasmoPortHandlers(rootDir: string): Promise<Array<{ name: string; filePath: string }>> {
  return findPlasmoSubdirHandlers(rootDir, "ports");
}

function generatePlasmoMessagesBridgeCode(
  handlers: Array<{ name: string; filePath: string }>,
  portHandlers: Array<{ name: string; filePath: string }> = [],
): string {
  const clientEntry = resolveRuntimeModule("client");
  const msgImports = handlers
    .map((h, i) => `import * as __msg_${i} from ${JSON.stringify(h.filePath.replaceAll("\\", "/"))};`)
    .join("\n");
  const portImports = portHandlers
    .map((h, i) => `import * as __port_${i} from ${JSON.stringify(h.filePath.replaceAll("\\", "/"))};`)
    .join("\n");
  const msgEntries = handlers
    .map(
      (h, i) =>
        `  ${JSON.stringify(h.name)}: ((__msg_${i} as any).default ?? (__msg_${i} as any).handler),`,
    )
    .join("\n");
  const portEntries = portHandlers
    .map(
      (h, i) =>
        `  ${JSON.stringify(h.name)}: ((__port_${i} as any).default ?? (__port_${i} as any).handler),`,
    )
    .join("\n");
  return `${msgImports}
${portImports}
import { browser } from ${JSON.stringify(clientEntry)};

const __plasmoHandlers: Record<string, (req: any, res: any) => any> = {
${msgEntries}
};

const __plasmoPortHandlers: Record<string, (req: any, res: any) => any> = {
${portEntries}
};

if (Object.keys(__plasmoHandlers).length > 0) {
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
}

if (Object.keys(__plasmoPortHandlers).length > 0) {
  browser?.runtime?.onConnect?.addListener?.((port: any) => {
    const handler = port?.name ? __plasmoPortHandlers[port.name] : undefined;
    if (typeof handler !== "function") return;
    const res = {
      send(data: unknown) {
        port.postMessage(data);
      },
    };
    port.onMessage?.addListener?.((msg: any) => {
      const body = msg && typeof msg === "object" && "body" in msg ? msg.body : msg;
      Promise.resolve(handler({ name: port.name, body, port }, res)).catch((err) => {
        port.postMessage({ error: err instanceof Error ? err.message : String(err) });
      });
    });
  });
}
`;
}

/** `matches`, `runAt`, `allFrames` and `world` lines of a generated `defineContentScript`. */
function plasmoContentOptionLines(meta?: { matches?: string[] | undefined; runAt?: string | undefined; allFrames?: boolean | undefined; world?: string | undefined }): string {
  const matches = JSON.stringify(meta?.matches && meta.matches.length > 0 ? meta.matches : ["<all_urls>"]);
  return [
    `  matches: ${matches},`,
    meta?.runAt ? `  runAt: ${JSON.stringify(meta.runAt)},` : "",
    meta?.allFrames !== undefined ? `  allFrames: ${JSON.stringify(meta.allFrames)},` : "",
    meta?.world ? `  world: ${JSON.stringify(meta.world)},` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * A content script that mounts a Plasmo Vue or Svelte component (`contents/*.vue`, `contents/*.svelte`) in a shadow root.
 * Vue keeps Plasmo's hooks in `export default { plasmo: { getStyle, ... } }`; Svelte exports them from `<script context="module">`.
 */
export function wrapPlasmoFrameworkCsui(
  framework: "vue" | "svelte",
  componentImport: string,
  clientImportLiteral: string,
  meta?: { matches?: string[] | undefined; runAt?: string | undefined; allFrames?: boolean | undefined; world?: string | undefined },
): string {
  const bridge =
    framework === "vue"
      ? `import { createApp } from "vue";
const bridge = {
  createElement: (component: unknown, props?: unknown) => ({ component, props }),
  createRoot: (container: Element) => {
    let app: { unmount(): void } | undefined;
    return {
      render: ({ component, props }: any) => {
        const instance = createApp(component, props);
        instance.mount(container);
        app = instance;
      },
      unmount: () => app?.unmount(),
    };
  },
};
const hooks = (__PlasmoMod as any).default?.plasmo ?? {};`
      : `import * as svelte from "svelte";
const bridge = {
  createElement: (component: unknown, props?: unknown) => ({ component, props }),
  createRoot: (container: Element) => {
    let instance: any;
    return {
      render: ({ component, props }: any) => {
        // Svelte 5 mounts with \`mount\`; Svelte 4 builds a class instance.
        instance = typeof (svelte as any).mount === "function"
          ? (svelte as any).mount(component, { target: container, props })
          : new component({ target: container, props });
      },
      unmount: () => ((svelte as any).unmount ? (svelte as any).unmount(instance) : instance?.$destroy?.()),
    };
  },
};
const hooks = {};`;
  return `import * as __PlasmoMod from ${JSON.stringify(componentImport)};
import { defineContentScript, mountPlasmoCsui } from ${clientImportLiteral};
${bridge}

export default defineContentScript({
${plasmoContentOptionLines(meta)}
  async main(ctx) {
    const cleanup = await mountPlasmoCsui({ ...(__PlasmoMod as any), ...hooks }, bridge);
    ctx?.onInvalidated?.(cleanup);
  },
});
`;
}

function wrapPlasmoCsuiSource(
  sourcePath: string,
  source: string,
  clientImport: string,
  meta?: { matches?: string[] | undefined; runAt?: string | undefined; allFrames?: boolean | undefined; world?: string | undefined; importRaw?: boolean },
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
import { defineContentScript, mountPlasmoCsui } from ${JSON.stringify(clientImport)};
import { createElement } from "react";
import { createRoot } from "react-dom/client";

export default defineContentScript({
  matches: ${literalMatches},
${runAtLine}${allFramesLine}${worldLine}  async main(ctx) {
    const cleanup = await mountPlasmoCsui(__PlasmoMod as any, { createElement, createRoot });
    ctx?.onInvalidated?.(cleanup);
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
    name: "extkit-plasmo-compat",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:extkit-plasmo-messages$/ }, () => ({
        path: "virtual:extkit-plasmo-messages",
        namespace: "extkit-plasmo-msgs",
      }));
      builder.onLoad({ filter: /.*/, namespace: "extkit-plasmo-msgs" }, async () => {
        const handlers = await findPlasmoMessageHandlers(rootDir);
        const portHandlers = await findPlasmoPortHandlers(rootDir);
        return {
          contents:
            handlers.length > 0 || portHandlers.length > 0
              ? generatePlasmoMessagesBridgeCode(handlers, portHandlers)
              : "",
          loader: "ts",
        };
      });
      builder.onLoad({ filter: /[\\/]background(?:[\\/]index)?\.(ts|js|mts|mjs)$/ }, async (args) => {
        if (args.path.replaceAll("\\", "/").endsWith("/.extkit/background.ts")) return undefined;
        const handlers = await findPlasmoMessageHandlers(rootDir);
        const portHandlers = await findPlasmoPortHandlers(rootDir);
        if (handlers.length === 0 && portHandlers.length === 0) return undefined;
        const src = await Bun.file(args.path).text();
        if (src.includes("virtual:extkit-plasmo-messages")) return undefined;
        return {
          contents: `import "virtual:extkit-plasmo-messages";\n${src}`,
          loader: args.path.endsWith(".js") || args.path.endsWith(".mjs") ? "js" : "ts",
        };
      });
      builder.onResolve({ filter: /\?plasmo-raw$/ }, (args) => ({
        path: args.path,
        namespace: "extkit-plasmo-raw",
      }));
      builder.onLoad({ filter: /.*/, namespace: "extkit-plasmo-raw" }, async (args) => {
        const realPath = args.path.replace(/\?plasmo-raw$/, "");
        return {
          contents: await Bun.file(realPath).text(),
          loader: realPath.endsWith(".jsx") ? "jsx" : "tsx",
        };
      });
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
          // `~style.css` (no slash) is the same alias as `~/style.css`: the source folder.
          resolvedPath = join(baseRoot, rawSpec.slice(1));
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
          // `~style.css` (no slash) is the same alias as `~/style.css`: the source folder.
          resolvedPath = join(baseRoot, rawSpec.slice(1));
        } else {
          resolvedPath = resolve(args.resolveDir || dirname(args.importer), rawSpec);
        }
        return {
          path: `${prefix}${resolvedPath}`,
          namespace: "extkit-plasmo-scheme",
        };
      });
      builder.onLoad({ filter: /.*/, namespace: "extkit-plasmo-scheme" }, async (args) => {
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
      builder.onResolve({ filter: /^@plasmohq\/(?:storage|messaging|use-hashed-state)\/hook$/ }, () => ({
        path: reactEntry,
      }));
      builder.onResolve({ filter: /^@plasmohq\/use-hashed-state$/ }, () => ({
        path: reactEntry,
      }));
      builder.onResolve({ filter: /^@plasmohq\/persistent$/ }, () => ({
        path: "extkit-plasmo-persistent",
        namespace: "extkit-plasmo",
      }));
      builder.onResolve({ filter: /^@plasmohq\/selector$/ }, () => ({
        path: "extkit-plasmo-selector",
        namespace: "extkit-plasmo",
      }));
      builder.onResolve({ filter: /^@plasmohq\/permission-ui$/ }, () => ({
        path: "extkit-plasmo-permission-ui",
        namespace: "extkit-plasmo",
      }));
      builder.onResolve({ filter: /^extra\/cache-busting$/ }, () => ({
        path: "extkit-plasmo-cache-busting",
        namespace: "extkit-plasmo",
      }));
      builder.onResolve({ filter: /^@plasmohq\/storage$/ }, () => ({
        path: "extkit-plasmo-storage",
        namespace: "extkit-plasmo",
      }));
      builder.onResolve({ filter: /^@plasmohq\/messaging(?:\/port)?$/ }, (args) => ({
        path: args.path === "@plasmohq/messaging/port" ? "extkit-plasmo-messaging-port" : "extkit-plasmo-messaging",
        namespace: "extkit-plasmo",
      }));
      builder.onResolve({ filter: /^plasmo$/ }, () => ({
        path: clientEntry,
      }));

      builder.onLoad({ filter: /^extkit-plasmo-storage$/, namespace: "extkit-plasmo" }, () => ({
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
    if (!this.pw) throw new Error("[extkit/plasmo] SecureStorage requires setPassword(password) before get/set.");
    return this.pw;
  }
  async get(key) { return storage.defineSecureItem(\`\${this.area}:\${key}\`, { fallback: undefined, password: this._requirePw() }).getValue(); }
  async set(key, value) { return storage.defineSecureItem(\`\${this.area}:\${key}\`, { fallback: value, password: this._requirePw() }).setValue(value); }
}
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-plasmo-messaging$/, namespace: "extkit-plasmo" }, () => ({
        contents: `export {
  sendToBackground,
  sendToContentScript,
  sendToActiveContentScript,
  relay,
  relayMessage,
  sendToBackgroundViaRelay,
  sendViaRelay,
  getPort,
  removePort,
  listenPort as listen,
} from ${JSON.stringify(clientEntry)};
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-plasmo-messaging-port$/, namespace: "extkit-plasmo" }, () => ({
        contents: `export {
  getPort,
  removePort,
  listenPort as listen,
} from ${JSON.stringify(clientEntry)};
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-plasmo-persistent$/, namespace: "extkit-plasmo" }, () => ({
        contents: `export { PersistStorage } from ${JSON.stringify(clientEntry)};
export { usePersistent } from ${JSON.stringify(reactEntry)};
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-plasmo-selector$/, namespace: "extkit-plasmo" }, () => ({
        contents: `export { startElementSelector } from ${JSON.stringify(clientEntry)};
export { useSelector } from ${JSON.stringify(reactEntry)};
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-plasmo-permission-ui$/, namespace: "extkit-plasmo" }, () => ({
        contents: `export { requestHostPermissions, hasHostPermissions } from ${JSON.stringify(clientEntry)};
export { usePermissionRequest } from ${JSON.stringify(reactEntry)};
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /^extkit-plasmo-cache-busting$/, namespace: "extkit-plasmo" }, () => ({
        contents: `export { cacheBustUrl } from ${JSON.stringify(clientEntry)};
`,
        loader: "ts",
      }));

      builder.onLoad({ filter: /[\\/]contents[\\/][^\\/]+\.(tsx|jsx)$/ }, async (args) => {
        if (args.namespace === "extkit-plasmo-raw") return undefined;
        const src = await Bun.file(args.path).text();
        const wrapped = wrapPlasmoCsuiSource(args.path, src, clientEntry);
        if (wrapped === src) return undefined;
        return { contents: wrapped, loader: "tsx" };
      });
    },
  };
}

/**
 * Plasmo lets `package.json#manifest` name files with its `~` alias (`~rules/ads.json`), meaning the source folder.
 * extkit serves such files from `public/`, so the value becomes `rules/ads.json` and the file is listed in `files`.
 */
export function rewritePlasmoManifestPaths(
  value: Record<string, unknown>,
  rootDir: string,
  files: Array<{ from: string; rel: string }>,
): Record<string, unknown> {
  const bases = existsSync(join(rootDir, "src")) ? [join(rootDir, "src"), rootDir] : [rootDir];
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const m = v.match(/^~\/?([^~].*)$/);
      if (!m) return v;
      const rel = m[1]!;
      const from = bases.map((b) => join(b, rel)).find((p) => existsSync(p));
      if (!from) return v;
      if (!files.some((f) => f.rel === rel)) files.push({ from, rel });
      return rel;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as Record<string, unknown>;
}

/**
 * Points relative imports at the same files after a source file moves from `fromDir` to `toDir`. Plasmo's scheme
 * imports (`url:./a.html`, `data-text:./a.css`, ...) are relative to the file too, so they move with it.
 */
export function rebasePlasmoSpecifiers(code: string, fromDir: string, toDir: string): string {
  return code.replace(
    /(from\s+|import\s*\(\s*|import\s+)(["'])((?:(?:data-text|data-base64|data-url|url|raw|raw-env):)?)(\.\.?\/[^"']+)\2/g,
    (_m, prefix: string, q: string, scheme: string, spec: string) => {
      const targetAbs = resolve(fromDir, spec);
      let rel = relative(toDir, targetAbs).replaceAll("\\", "/");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      return `${prefix}${q}${scheme}${rel}${q}`;
    },
  );
}

function rewritePlasmoImports(code: string): string {
  return code
    .replace(/from\s+["']plasmo["']/g, 'from "extkitjs/client"')
    .replace(/from\s+["']@plasmohq\/(?:storage|messaging|use-hashed-state)\/hook["']/g, 'from "extkitjs/react"')
    .replace(/from\s+["']@plasmohq\/use-hashed-state["']/g, 'from "extkitjs/react"')
    .replace(/from\s+["']@plasmohq\/(?:storage|messaging(?:\/port)?|persistent|selector|permission-ui)["']/g, 'from "extkitjs/client"')
    .replace(/from\s+["']extra\/cache-busting["']/g, 'from "extkitjs/client"')
    .replace(/from\s+(["'])data-text:([^"']+)\1/g, 'from $1$2?raw$1')
    .replace(/from\s+(["'])data-base64:([^"']+)\1/g, 'from $1$2?inline$1');
}

/**
 * Migrates a Plasmo project (`popup.tsx`, `contents/*.tsx`, `package.json#manifest`, `assets/`)
 * into a native `extkit` layout (`extkit.config.ts`, `entrypoints/`, `public/`).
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
  warnings.push(...detectPlasmoFeatureWarnings(absRoot));

  const tildeFiles: Array<{ from: string; rel: string }> = [];
  const manifest = rewritePlasmoManifestPaths(readPlasmoPackageManifest(absRoot, { keepEnv: true }), absRoot, tildeFiles);
  // Plasmo always gives the extension a toolbar button, with or without a popup page; keep it.
  if (!(await discoverPlasmoEntrypoints(absRoot, { writeAutoBg: false })).some((e) => e.kind === "popup") && !("action" in manifest) && !("browser_action" in manifest)) manifest["action"] = {};
  const configOut = join(absRoot, "extkit.config.ts");
  if (!existsSync(configOut)) {
    const hasLocalExtkit = existsSync(join(absRoot, "node_modules", "extkitjs"));
    const header = hasLocalExtkit
      ? `import { defineConfig } from "extkitjs";\n\n`
      : `const defineConfig = <T,>(c: T): T => c;\n\n`;
    const configCode = `${header}export default defineConfig({\n  manifest: ${manifestSourceWithEnv(manifest)},\n});\n`;
    actions.push({
      kind: "create",
      to: configOut,
      description: "Generate extkit.config.ts from package.json manifest",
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

    // A dry run does not write the generated Vue/Svelte wrapper, so there is nothing to read yet.
    const raw = dryRun && /\.(vue|svelte)$/.test(ep.inputPath) ? "" : await readFile(ep.inputPath, "utf8");
    const srcDirOfEp = dirname(ep.inputPath);
    const rebased = rebasePlasmoSpecifiers(raw, srcDirOfEp, outEntryDir);
    let nextCode = rewritePlasmoImports(rebased).replaceAll(JSON.stringify(resolveRuntimeModule("client")), '"extkitjs/client"');
    if (
      ep.kind === "content" &&
      raw !== "" &&
      !/\bdefineContentScript\b/.test(raw) &&
      !/\bexport\s+default\b/.test(raw)
    ) {
      // A plain script (no component): native content scripts must say where they run, so add what Plasmo's
      // `config` (or its default of every page) said.
      nextCode = `import { defineContentScript } from "extkitjs/client";\n${nextCode}\nexport default defineContentScript({\n${plasmoContentOptionLines(ep)}\n  main() {},\n});\n`;
    }
    if (
      ep.kind === "content" &&
      (ext === ".tsx" || ext === ".jsx") &&
      !/\bdefineContentScript\b/.test(raw) &&
      /\bexport\s+default\b/.test(raw)
    ) {
      let relOrig = relative(outEntryDir, ep.inputPath).replaceAll("\\", "/");
      if (!relOrig.startsWith(".")) relOrig = `./${relOrig}`;
      nextCode = wrapPlasmoCsuiSource(relOrig, nextCode, "extkitjs/client", {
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

  // Files the manifest names with Plasmo's `~` alias (a declarativeNetRequest rules file, say) go to public/.
  for (const file of tildeFiles) {
    const dest = join(absRoot, "public", file.rel);
    actions.push({ kind: "copy", from: file.from, to: dest, description: `Copy manifest file ${file.rel} -> public/${file.rel}` });
    if (!dryRun) {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(file.from, dest);
    }
  }

  const assetsDir = join(absRoot, "assets");
  if (existsSync(assetsDir)) {
    const publicDir = join(absRoot, "public");
    const glob = new Bun.Glob("**/*");
    for (const rel of await scanSorted(glob, { cwd: assetsDir, onlyFiles: true })) {
      const src = join(assetsDir, rel);
      const dest = join(publicDir, rel);
      actions.push({ kind: "copy", from: src, to: dest, description: `Copy asset ${rel} -> public/${rel}` });
      if (!dryRun) {
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(src, dest);
      }
    }
  }

  if (isPlasmo) {
    for (const step of [await rewritePlasmoScripts(absRoot, dryRun), await ensureExtkitDependency(absRoot, dryRun)]) {
      if (step) actions.push(step);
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

/**
 * The manifest as source code, with every `$NAME` in a string turned into `process.env.NAME`. Plasmo fills these in from
 * the environment files when it builds; copying the values of whichever file was read at migration time would make a
 * production build carry the development values. Bun loads `.env`, `.env.local` and `.env.<NODE_ENV>` into
 * `process.env` before the config runs.
 */
export function manifestSourceWithEnv(manifest: Record<string, unknown>): string {
  const json = JSON.stringify(manifest, null, 2);
  return json.replace(/"((?:[^"\\]|\\.)*)"/g, (literal, body: string) => {
    if (!/\$[A-Z0-9_]+/.test(body)) return literal;
    let text: string;
    try {
      text = JSON.parse(literal) as string;
    } catch {
      return literal;
    }
    // A value that is only one variable is left out of the manifest when the variable is not set, like Plasmo does.
    const only = /^\$([A-Z0-9_]+)$/.exec(text);
    if (only) return `process.env.${only[1]}`;
    const escaped = text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
    return `\`${escaped.replace(/\$([A-Z0-9_]+)/g, (_m, name: string) => `\${process.env.${name} ?? ""}`)}\``;
  });
}
