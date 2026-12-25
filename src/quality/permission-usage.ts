// Finds which extension APIs a source file calls, by reading its syntax tree, and maps each to the manifest
// permission it needs. Direct uses (`chrome.cookies.getAll`) are certain; anything built at runtime
// (`chrome[name]`) is reported as dynamic and never produces an error.
import { parseSync } from "oxc-parser";

export interface ApiUse {
  /** The API path, e.g. `["cookies", "getAll"]` for `chrome.cookies.getAll`. */
  path: string[];
  line: number;
  /**
   * The API is only looked at, not called: `typeof chrome.sidePanel`, `if (chrome.sidePanel)`, `chrome.offscreen?.x`,
   * `chrome.sidePanel && ...`. Cross-browser code does this by design, so such a use never needs its permission.
   */
  guard?: boolean;
}

/** A `fetch()` whose address is a literal, so the site it reaches is known. */
export interface FetchUse {
  /** The address as written, up to the first part that is built at runtime. */
  url: string;
  line: number;
}

export interface FileApiUsage {
  uses: ApiUse[];
  /** `fetch("https://…")` calls with a literal address (or a literal start of one). */
  fetches: FetchUse[];
  /** The file reads the API object with a computed name or passes the whole object around. */
  dynamic: boolean;
}

type Node = { type: string; [key: string]: unknown };
const ROOTS = new Set(["chrome", "browser"]);
const GLOBAL_OBJECTS = new Set(["globalThis", "self", "window"]);

/** `tabs` members that work without the `tabs` permission (the rest read `url`, `title` or `favIconUrl`). */
const TABS_WITHOUT_PERMISSION = new Set([
  "create", "update", "remove", "reload", "sendMessage", "connect", "highlight", "move", "duplicate",
  "goBack", "goForward", "onActivated", "onRemoved", "onCreated", "captureVisibleTab",
  "onMoved", "onReplaced", "onHighlighted", "onAttached", "onDetached", "TAB_ID_NONE",
  // These need host permissions or activeTab, or nothing at all, but never the "tabs" permission.
  "executeScript", "insertCSS", "removeCSS", "discard", "group", "ungroup", "setZoom", "getZoom", "setZoomSettings",
  "getZoomSettings", "detectLanguage", "onZoomChange", "toggleMuted",
]);

/**
 * These `tabs` members run without the `tabs` permission, but `url`, `title` and `favIconUrl` are left out of what they
 * return. Whether the permission is needed depends on what the code reads, so a use is only a suggestion.
 */
const TABS_SOFT = new Set(["query", "get", "getCurrent", "onUpdated", "getSelected", "getAllInWindow"]);

/** True when the API call needs its permission only if the code reads fields we cannot see (see `TABS_SOFT`). */
export function isSoftUse(path: string[]): boolean {
  return path[0] === "tabs" && path[1] !== undefined && TABS_SOFT.has(path[1]);
}

/** APIs whose namespace is also the permission name. */
const SAME_NAME = new Set([
  "alarms", "bookmarks", "browsingData", "contentSettings", "contextMenus", "cookies", "debugger",
  "declarativeContent", "declarativeNetRequest", "desktopCapture", "downloads", "fontSettings", "gcm",
  "history", "identity", "idle", "management", "notifications", "offscreen", "pageCapture", "power",
  "printerProvider", "privacy", "processes", "proxy", "readingList", "search", "scripting", "sessions",
  "sidePanel", "storage", "tabCapture", "tabGroups", "topSites", "tts", "ttsEngine", "userScripts",
  "vpnProvider", "wallpaper", "webNavigation", "webRequest", "favicon", "publicSuffix",
]);

/** The permission an API path needs, or undefined when it needs none (or is not one we know). */
export function permissionForApi(path: string[]): string | undefined {
  const [api, member, sub] = path;
  if (!api) return undefined;
  if (api === "tabs") return !member || TABS_WITHOUT_PERMISSION.has(member) ? undefined : "tabs";
  if (api === "menus") return "menus"; // Firefox's name for contextMenus (see `permissionAliases`)
  // These work for any extension, without the "management" permission.
  if (api === "management" && member && ["getSelf", "uninstallSelf", "getPermissionWarningsById", "getPermissionWarningsByManifest", "launchApp"].includes(member)) return undefined;
  if (api === "runtime" && member && ["connectNative", "sendNativeMessage"].includes(member)) return "nativeMessaging";
  if (api === "system" && member && ["cpu", "memory", "storage", "display"].includes(member)) return `system.${member}`;
  if (api === "storage" && member === "managed") return "storage";
  if (api === "action" || api === "runtime" || api === "i18n" || api === "extension" || api === "windows") return undefined;
  if (api === "declarativeNetRequest" && member === "getMatchedRules" && sub === undefined) return "declarativeNetRequest";
  return SAME_NAME.has(api) ? api : undefined;
}

/**
 * Whether the declared permissions cover a needed one. Some names stand for each other: Firefox takes "menus" or
 * "contextMenus" for the same API, and Chrome has three declarativeNetRequest permissions.
 */
export function permissionSatisfied(needed: string, declared: readonly string[]): boolean {
  if (declared.includes(needed)) return true;
  if (needed === "menus") return declared.includes("contextMenus");
  if (needed === "contextMenus") return declared.includes("menus");
  if (needed === "declarativeNetRequest") return declared.some((d) => d.startsWith("declarativeNetRequest"));
  return false;
}

/** The other way round: a declared permission counts as used when the code uses the API it (or its alias) stands for. */
export function declaredPermissionUsed(declared: string, detected: ReadonlySet<string>): boolean {
  if (detected.has(declared)) return true;
  if (declared === "contextMenus") return detected.has("menus");
  if (declared === "menus") return detected.has("contextMenus");
  if (declared.startsWith("declarativeNetRequest")) return detected.has("declarativeNetRequest");
  return false;
}

/** `fetch`, `globalThis.fetch`, `self.fetch` or `window.fetch`. */
function isFetchCallee(callee: unknown): boolean {
  if (!isNode(callee)) return false;
  if (callee.type === "Identifier") return callee.name === "fetch";
  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    isNode(callee.object) &&
    callee.object.type === "Identifier" &&
    GLOBAL_OBJECTS.has(callee.object.name as string) &&
    isNode(callee.property) &&
    callee.property.name === "fetch"
  );
}

/**
 * The address a `fetch` argument spells out: a string, or a template whose first part holds a full `https://host/`
 * (`\`https://api.x.com/v1/${id}\``). Undefined when the host is built at runtime or the address is relative.
 */
function literalUrl(arg: unknown): string | undefined {
  if (!isNode(arg)) return undefined;
  let text: string | undefined;
  let complete = true;
  if (arg.type === "Literal" && typeof arg.value === "string") text = arg.value;
  else if (arg.type === "TemplateLiteral") {
    const quasis = arg.quasis as Array<{ value?: { cooked?: string | null } }> | undefined;
    text = quasis?.[0]?.value?.cooked ?? undefined;
    complete = ((arg.expressions as unknown[] | undefined)?.length ?? 0) === 0;
  }
  if (!text) return undefined;
  const m = /^(?:https?|wss?):\/\/[^/?#]+/.exec(text);
  if (!m) return undefined;
  // A template that stops right after the host may continue it at runtime (`https://a.com${port}`).
  if (!complete && text.length === m[0].length) return undefined;
  return text;
}

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";

function lineOf(code: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < code.length; i++) if (code.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * Reads one file. Throws when the file cannot be parsed, so the caller can fall back to a pattern scan.
 */
export function analyzeApiUsage(filename: string, code: string): FileApiUsage {
  const failed = (r: ReturnType<typeof parseSync>) => r.errors.some((e) => e.severity === "Error");
  let parsed = parseSync(filename, code);
  // A `.js` file with JSX in it (common in React projects) only parses with JSX switched on.
  if (failed(parsed) && /\.(?:js|mjs|cjs)$/.test(filename)) parsed = parseSync(filename, code, { lang: "jsx" });
  if (failed(parsed)) throw new Error(`cannot parse ${filename}`);

  const uses: ApiUse[] = [];
  const fetches: FetchUse[] = [];
  let dynamic = false;
  // Local names that stand for the API object (`const api = chrome`) or one namespace of it (`const { tabs } = chrome`).
  const rootAliases = new Set<string>(ROOTS);
  const nsAliases = new Map<string, string[]>();

  /** The API path of an expression like `chrome.a.b`, `api.a`, `ns.b`, or undefined when it is something else. */
  const pathOf = (node: unknown): string[] | undefined => {
    let n = node;
    const parts: string[] = [];
    for (;;) {
      if (!isNode(n)) return undefined;
      if (n.type === "ChainExpression") n = n.expression;
      else if (n.type === "TSNonNullExpression" || n.type === "ParenthesizedExpression") n = n.expression;
      // `typeof browser !== "undefined" ? browser : chrome`, `browser ?? chrome`, `a = chrome`: the same API object.
      else if (n.type === "ConditionalExpression") {
        const found = pathOf(n.consequent) ?? pathOf(n.alternate);
        return found === undefined ? undefined : [...found, ...parts];
      } else if (n.type === "LogicalExpression") {
        const found = pathOf(n.left) ?? pathOf(n.right);
        return found === undefined ? undefined : [...found, ...parts];
      } else if (n.type === "AssignmentExpression" && n.operator === "=") n = n.right;
      else if (n.type === "MemberExpression") {
        const prop = n.property as Node;
        if (!n.computed && prop.type === "Identifier") parts.unshift(prop.name as string);
        else if (n.computed && prop.type === "Literal" && typeof prop.value === "string") parts.unshift(prop.value);
        else {
          if (pathOf(n.object) !== undefined) dynamic = true;
          return undefined;
        }
        n = n.object;
      } else if (n.type === "Identifier") {
        const name = n.name as string;
        if (rootAliases.has(name)) return parts;
        const ns = nsAliases.get(name);
        return ns ? [...ns, ...parts] : undefined;
      } else return undefined;
    }
  };

  const record = (path: string[], offset: number, guard = false) => {
    if (path.length > 0) uses.push({ path, line: lineOf(code, offset), ...(guard ? { guard: true } : {}) });
  };

  /** `chrome.offscreen?.createDocument`: an optional step in the chain asks whether the API exists. */
  const hasOptionalStep = (node: unknown): boolean => {
    let n = node;
    while (isNode(n)) {
      if (n.type === "ChainExpression" || n.type === "TSNonNullExpression" || n.type === "ParenthesizedExpression") n = n.expression;
      else if (n.type === "MemberExpression") {
        if (n.optional === true) return true;
        n = n.object;
      } else return false;
    }
    return false;
  };

  const unwrap = (n: unknown): unknown =>
    isNode(n) && (n.type === "ChainExpression" || n.type === "ParenthesizedExpression" || n.type === "TSNonNullExpression") ? unwrap(n.expression) : n;

  const visit = (node: unknown, guarded = false): void => {
    if (Array.isArray(node)) return void node.forEach((n) => visit(n, guarded));
    if (!isNode(node)) return;

    // A condition that only looks at an API (`if (chrome.sidePanel)`, `chrome.sidePanel && ...`, `!chrome.sidePanel`) does
    // not call it; a call inside the condition still does.
    const visitCondition = (n: unknown): void => {
      const u = unwrap(n);
      if (!isNode(u)) return void visit(n, guarded);
      if (u.type === "MemberExpression") return void visit(u, true);
      if (u.type === "UnaryExpression" && u.operator === "!") return void visitCondition(u.argument);
      if (u.type === "LogicalExpression") {
        visitCondition(u.left);
        visitCondition(u.right);
        return;
      }
      visit(n, guarded);
    };
    if (node.type === "UnaryExpression" && node.operator === "typeof") return void visit(node.argument, true);
    if (node.type === "UnaryExpression" && node.operator === "!") return void visitCondition(node.argument);
    if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
      visitCondition(node.test);
      for (const key of Object.keys(node)) if (key !== "type" && key !== "test" && key !== "start" && key !== "end") visit(node[key], guarded);
      return;
    }
    if (node.type === "LogicalExpression") {
      visitCondition(node.left);
      visit(node.right, guarded);
      return;
    }

    // `let api; api = chrome;`
    if (node.type === "AssignmentExpression" && node.operator === "=" && isNode(node.left) && node.left.type === "Identifier") {
      const rightPath = pathOf(node.right);
      if (rightPath) {
        if (rightPath.length === 0) rootAliases.add(node.left.name as string);
        else nsAliases.set(node.left.name as string, rightPath);
      }
    }

    if (node.type === "VariableDeclarator" && node.init) {
      const id = node.id as Node;
      const initPath = pathOf(node.init);
      if (initPath && id.type === "Identifier") {
        if (initPath.length === 0) rootAliases.add(id.name as string);
        else nsAliases.set(id.name as string, initPath);
      } else if (initPath && id.type === "ObjectPattern") {
        for (const prop of (id.properties as Node[]) ?? []) {
          if (prop.type !== "Property" || (prop.key as Node).type !== "Identifier") {
            dynamic = true;
            continue;
          }
          const key = (prop.key as Node).name as string;
          const local = prop.value as Node;
          const target = local.type === "AssignmentPattern" ? (local.left as Node) : local;
          const full = [...initPath, key];
          if (target.type === "Identifier") nsAliases.set(target.name as string, full);
          record(full, prop.start as number);
        }
      }
    }

    if (node.type === "CallExpression" && isFetchCallee(node.callee)) {
      const url = literalUrl((node.arguments as unknown[] | undefined)?.[0]);
      if (url) fetches.push({ url, line: lineOf(code, node.start as number) });
    }

    if (node.type === "MemberExpression") {
      const p = pathOf(node);
      if (p && p.length > 0) {
        record(p, node.start as number, guarded || hasOptionalStep(node));
        return; // the inner parts of this chain are the same use
      }
    }
    // `chrome` or `api` used as a bare value (passed to a function, stored): we cannot see what is called on it.
    if (node.type === "Identifier" && rootAliases.has(node.name as string)) {
      // Only matters when it is not the object of a member chain, which the branch above already handled.
    }

    for (const key of Object.keys(node)) {
      if (key === "type" || key === "start" || key === "end") continue;
      visit(node[key]);
    }
  };

  // `globalThis.chrome.x` / `self.chrome.x` / `window.chrome.x`: treat `globalThis.chrome` as the root.
  const body = parsed.program as unknown as Node;
  const normalize = (n: unknown): void => {
    if (Array.isArray(n)) return void n.forEach(normalize);
    if (!isNode(n)) return;
    if (
      n.type === "MemberExpression" &&
      !n.computed &&
      isNode(n.object) &&
      n.object.type === "Identifier" &&
      GLOBAL_OBJECTS.has(n.object.name as string) &&
      isNode(n.property) &&
      ROOTS.has(n.property.name as string)
    ) {
      n.type = "Identifier";
      n.name = (n.property as Node).name;
      delete n.object;
      delete n.property;
    }
    for (const key of Object.keys(n)) if (key !== "type") normalize(n[key]);
  };
  normalize(body);

  // A file that declares its own `chrome` or `browser` (a function parameter, a local object, a mock) is not calling the
  // extension API through that name. Names the file also binds to the real API (`const browser = chrome`) stay.
  const mentionsRoot = (n: unknown): boolean => {
    if (Array.isArray(n)) return n.some(mentionsRoot);
    if (!isNode(n)) return false;
    if (n.type === "Identifier" && ROOTS.has(n.name as string)) return true;
    return Object.keys(n).some((k) => k !== "type" && mentionsRoot(n[k]));
  };
  const shadowed = new Set<string>();
  const bindingNames = (p: unknown): string[] => {
    if (!isNode(p)) return [];
    if (p.type === "Identifier") return [p.name as string];
    if (p.type === "AssignmentPattern") return bindingNames(p.left);
    if (p.type === "RestElement") return bindingNames(p.argument);
    return [];
  };
  const findShadows = (n: unknown): void => {
    if (Array.isArray(n)) return void n.forEach(findShadows);
    if (!isNode(n)) return;
    if (/Function/.test(n.type) && Array.isArray(n.params)) {
      for (const p of n.params as unknown[]) for (const name of bindingNames(p)) if (ROOTS.has(name)) shadowed.add(name);
    }
    if (n.type === "VariableDeclarator" && isNode(n.id) && n.id.type === "Identifier" && ROOTS.has(n.id.name as string) && !mentionsRoot(n.init)) {
      shadowed.add(n.id.name as string);
    }
    if (n.type === "ImportDeclaration" && !/webextension-polyfill|^extkitjs|^extkit\//.test(String((n.source as Node | undefined)?.value ?? ""))) {
      for (const spec of (n.specifiers as Node[] | undefined) ?? []) {
        const local = (spec.local as Node | undefined)?.name as string | undefined;
        if (local && ROOTS.has(local)) shadowed.add(local);
      }
    }
    for (const key of Object.keys(n)) if (key !== "type") findShadows(n[key]);
  };
  findShadows(body);
  for (const name of shadowed) rootAliases.delete(name);
  visit(body);
  return { uses, fetches, dynamic };
}

const CACHE_LIMIT = 4000;
const cache = new Map<string, FileApiUsage | Error>();

/**
 * `analyzeApiUsage` with a memory of files it has already read, keyed by file name and a hash of the text. The same
 * file is read again on every save in `extkit dev` and once per target in `extkit build -b chrome,firefox`; parsing is
 * most of what the build-time audit costs. A file that does not parse is remembered too. The result is shared, so
 * callers must not change it.
 */
export function analyzeApiUsageCached(filename: string, code: string): FileApiUsage {
  const key = `${filename}\0${code.length}\0${Bun.hash(code)}`;
  const hit = cache.get(key);
  if (hit) {
    if (hit instanceof Error) throw hit;
    return hit;
  }
  let result: FileApiUsage | Error;
  try {
    result = analyzeApiUsage(filename, code);
  } catch (err) {
    result = err instanceof Error ? err : new Error(String(err));
  }
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(key, result);
  if (result instanceof Error) throw result;
  return result;
}

/** For tests: how many files are remembered, and a way to forget them. */
export const apiUsageCache = { size: () => cache.size, clear: () => cache.clear() };

/** Component files that hold code inside `<script>` blocks (and, for Astro, a `---` frontmatter block). */
export const COMPONENT_FILE = /\.(?:vue|svelte|astro)$/;

/**
 * The code of a component file, in place: everything outside its script blocks becomes blank (line breaks kept), so
 * line numbers in a finding still match the file. Other files come back unchanged.
 */
export function scriptCodeOf(filename: string, text: string): string {
  if (!COMPONENT_FILE.test(filename)) return text;
  const keep = new Array<boolean>(text.length).fill(false);
  const mark = (from: number, to: number) => {
    for (let i = from; i < to; i++) keep[i] = true;
  };
  for (const m of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) mark(m.index! + m[0].indexOf(">") + 1, m.index! + m[0].length - "</script>".length);
  if (filename.endsWith(".astro")) {
    const fm = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (fm) mark(fm[0].indexOf(fm[1]!, 3), fm[0].indexOf(fm[1]!, 3) + fm[1]!.length);
  }
  let out = "";
  for (let i = 0; i < text.length; i++) out += keep[i] || text[i] === "\n" ? text[i] : " ";
  return out;
}
