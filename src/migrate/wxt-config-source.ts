// Reads the `manifest` of a wxt.config as source text, so a migrated config keeps the function instead of the one
// manifest it happened to return when the migration ran (`process.env.VERSION_OVERRIDE`, `env.command === "serve"`
// and `env.manifestVersion` are decided at build time, not at migration time).
import { parseSync } from "oxc-parser";

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface ManifestSource {
  /** The value of `manifest:`, exactly as written. */
  expression: string;
  /** Top-level statements of the config that the value uses (constants, helpers, imports), in file order. */
  preamble: string[];
  /** Imports from wxt the value refers to; they are not copied, because extkit has its own types. */
  droppedWxtNames: string[];
  /** Top-level statements that run code (a call, an if) and are not needed by the value, so they were not copied. */
  skipped: Array<{ line: number; code: string }>;
}

/** Names a statement assigns to (`pkg = ...`, `pkg.x = ...`, `count++`). */
function assignedNames(root: unknown): Set<string> {
  const names = new Set<string>();
  const rootOf = (n: unknown): string | undefined => {
    let cur = n as Node | undefined;
    while (cur && cur.type === "MemberExpression") cur = cur["object"] as Node;
    return cur?.type === "Identifier" ? String(cur["name"]) : undefined;
  };
  walk(root, (n) => {
    if (n.type === "AssignmentExpression") {
      const name = rootOf(n["left"]);
      if (name) names.add(name);
    } else if (n.type === "UpdateExpression") {
      const name = rootOf(n["argument"]);
      if (name) names.add(name);
    }
  });
  return names;
}

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";

/** Visits every node below `root`, parents first. */
function walk(root: unknown, visit: (n: Node, parent: Node | undefined) => void, parent?: Node): void {
  if (Array.isArray(root)) {
    for (const item of root) walk(item, visit, parent);
    return;
  }
  if (!isNode(root)) return;
  visit(root, parent);
  for (const [key, value] of Object.entries(root)) {
    if (key === "parent" || key === "loc" || key === "range") continue;
    walk(value, visit, root);
  }
}

/** Names a subtree reads. A property key or `a.b`'s `b` is not a read, so a key called `version` does not pull in a constant of that name. */
function referencedNames(root: unknown): Set<string> {
  const names = new Set<string>();
  walk(root, (n, parent) => {
    if (n.type !== "Identifier" || typeof n["name"] !== "string") return;
    if (parent?.type === "MemberExpression" && parent["property"] === n && parent["computed"] !== true) return;
    if (parent?.type === "Property" && parent["key"] === n && parent["computed"] !== true && parent["shorthand"] !== true) return;
    names.add(n["name"] as string);
  });
  return names;
}

/** Only literals: nothing to decide at build time, so the value can be read once, here. */
function isPureLiteral(node: Node): boolean {
  let pure = true;
  walk(node, (n) => {
    if (
      !["ObjectExpression", "ArrayExpression", "Property", "Literal", "Identifier", "UnaryExpression", "TemplateLiteral", "TemplateElement"].includes(n.type)
    ) {
      pure = false;
    }
    if (n.type === "TemplateLiteral" && Array.isArray(n["expressions"]) && n["expressions"].length > 0) pure = false;
  });
  // An identifier that is only a property key is fine; one that is read (a constant) is not.
  if (pure && referencedNames(node).size > 0) pure = false;
  return pure;
}

function collectBindingNames(pattern: unknown, out: string[]): void {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier") {
    out.push(String(pattern["name"]));
  } else if (pattern.type === "ObjectPattern" && Array.isArray(pattern["properties"])) {
    for (const prop of pattern["properties"] as Node[]) {
      if (!isNode(prop)) continue;
      if (prop.type === "RestElement") collectBindingNames(prop["argument"], out);
      else collectBindingNames(prop["value"], out);
    }
  } else if (pattern.type === "ArrayPattern" && Array.isArray(pattern["elements"])) {
    for (const el of pattern["elements"] as Node[]) collectBindingNames(el, out);
  } else if (pattern.type === "RestElement") {
    collectBindingNames(pattern["argument"], out);
  } else if (pattern.type === "AssignmentPattern") {
    collectBindingNames(pattern["left"], out);
  }
}

function declaredNames(stmt: Node): string[] {
  const out: string[] = [];
  const inner = stmt.type === "ExportNamedDeclaration" && isNode(stmt["declaration"]) ? (stmt["declaration"] as Node) : stmt;
  if (inner.type === "ImportDeclaration" && Array.isArray(inner["specifiers"])) {
    for (const s of inner["specifiers"] as Node[]) if (isNode(s["local"])) out.push(String((s["local"] as Node)["name"]));
  } else if (inner.type === "VariableDeclaration" && Array.isArray(inner["declarations"])) {
    for (const d of inner["declarations"] as Node[]) collectBindingNames(d["id"], out);
  } else if (inner.type === "FunctionDeclaration" && isNode(inner["id"])) {
    out.push(String((inner["id"] as Node)["name"]));
  }
  return out;
}

/** The object passed to `defineConfig(...)` or exported directly. */
function configObject(program: Node): Node | undefined {
  for (const stmt of (program["body"] as Node[]) ?? []) {
    if (stmt.type !== "ExportDefaultDeclaration") continue;
    let decl = stmt["declaration"] as Node;
    if (decl.type === "CallExpression" && Array.isArray(decl["arguments"])) decl = (decl["arguments"] as Node[])[0] ?? decl;
    if (decl.type === "ObjectExpression") return decl;
  }
  return undefined;
}

/**
 * The `manifest` of a wxt.config when it has to run at build time (a function, or an object that reads
 * `process.env` or a constant); undefined when it is plain data or cannot be read.
 */
export function extractManifestSource(configText: string, fileName = "wxt.config.ts"): ManifestSource | undefined {
  let program: Node;
  try {
    const parsed = parseSync(fileName, configText);
    if (parsed.errors.length > 0) return undefined;
    program = parsed.program as unknown as Node;
  } catch {
    return undefined;
  }
  const obj = configObject(program);
  const prop = ((obj?.["properties"] as Node[]) ?? []).find((p) => {
    const key = p["key"] as Node | undefined;
    return (
      p.type === "Property" &&
      p["computed"] !== true &&
      ((key?.type === "Identifier" && key["name"] === "manifest") || (key?.type === "Literal" && key["value"] === "manifest"))
    );
  });
  const value = prop?.["value"] as Node | undefined;
  if (!prop || !value || isPureLiteral(value)) return undefined;

  // Statements of the file the value needs, and the ones those need in turn.
  const statements = ((program["body"] as Node[]) ?? []).filter((s) => s.type !== "ExportDefaultDeclaration");
  const owner = new Map<string, Node>();
  for (const stmt of statements) for (const name of declaredNames(stmt)) owner.set(name, stmt);
  const needed = new Set<Node>();
  const droppedWxtNames: string[] = [];
  const queue = [...referencedNames(value)];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const stmt = owner.get(name);
    if (!stmt) continue;
    const from = stmt.type === "ImportDeclaration" ? String((stmt["source"] as Node)["value"]) : "";
    if (from === "wxt" || from.startsWith("wxt/") || from.startsWith("@wxt-dev/")) {
      droppedWxtNames.push(name);
      continue;
    }
    if (needed.has(stmt)) continue;
    needed.add(stmt);
    for (const dep of referencedNames(stmt)) queue.push(dep);
  }
  // A constant declared with `let pkg: T;` is filled in by a later statement (an if/else that reads package.json,
  // for example). Copy those statements too, and what they need, until nothing new is pulled in.
  const isDeclaration = (s: Node) => ["ImportDeclaration", "VariableDeclaration", "FunctionDeclaration", "ClassDeclaration", "ExportNamedDeclaration", "TSTypeAliasDeclaration", "TSInterfaceDeclaration"].includes(s.type);
  const declaredNeeded = () => new Set([...needed].flatMap((s) => declaredNames(s)));
  for (let grew = true; grew; ) {
    grew = false;
    const names = declaredNeeded();
    for (const stmt of statements) {
      if (needed.has(stmt) || isDeclaration(stmt)) continue;
      if (![...assignedNames(stmt)].some((n) => names.has(n))) continue;
      needed.add(stmt);
      grew = true;
      const more = [...referencedNames(stmt)];
      while (more.length > 0) {
        const name = more.pop()!;
        if (seen.has(name)) continue;
        seen.add(name);
        const owned = owner.get(name);
        if (!owned || needed.has(owned)) continue;
        const from = owned.type === "ImportDeclaration" ? String((owned["source"] as Node)["value"]) : "";
        if (from === "wxt" || from.startsWith("wxt/") || from.startsWith("@wxt-dev/")) {
          droppedWxtNames.push(name);
          continue;
        }
        needed.add(owned);
        for (const dep of referencedNames(owned)) more.push(dep);
      }
    }
  }
  const lineOf = (offset: number) => configText.slice(0, offset).split("\n").length;
  const skipped = statements
    .filter((s) => !needed.has(s) && !isDeclaration(s))
    .map((s) => ({ line: lineOf(s.start), code: configText.slice(s.start, s.end).split("\n")[0]!.trim().slice(0, 100) }));
  return {
    skipped,
    expression: configText.slice(value.start, value.end),
    preamble: statements.filter((s) => needed.has(s)).map((s) => configText.slice(s.start, s.end)),
    droppedWxtNames: [...new Set(droppedWxtNames)],
  };
}

export interface VitePluginSource {
  /** The plugin function's name (`jsoncAsJsonPlugin` for `jsoncAsJsonPlugin({ ... })`). */
  name: string;
  /** The element as written: `jsoncAsJsonPlugin({ ... })`. */
  code: string;
  /** Where the name is imported from, when it is imported. */
  from?: string;
}

/**
 * The plugins in `vite: () => ({ plugins: [ ... ] })` of a wxt.config, each with its source text, plus the top-level
 * statements (imports, constants) they use. Wrappers that only add types (`asWxtPlugin(x())`) are unwrapped.
 */
export function extractVitePlugins(
  configText: string,
  fileName = "wxt.config.ts",
): { plugins: VitePluginSource[]; preamble: string[] } | undefined {
  let program: Node;
  try {
    const parsed = parseSync(fileName, configText);
    if (parsed.errors.length > 0) return undefined;
    program = parsed.program as unknown as Node;
  } catch {
    return undefined;
  }
  const obj = configObject(program);
  const viteProp = ((obj?.["properties"] as Node[]) ?? []).find(
    (p) => p.type === "Property" && p["computed"] !== true && (p["key"] as Node | undefined)?.["name"] === "vite",
  );
  const viteValue = viteProp?.["value"] as Node | undefined;
  if (!viteValue) return undefined;
  let list: Node | undefined;
  walk(viteValue, (n) => {
    if (list || n.type !== "Property" || n["computed"] === true) return;
    if ((n["key"] as Node | undefined)?.["name"] === "plugins" && (n["value"] as Node | undefined)?.type === "ArrayExpression") list = n["value"] as Node;
  });
  if (!list) return undefined;

  const statements = ((program["body"] as Node[]) ?? []).filter((s) => s.type !== "ExportDefaultDeclaration");
  const owner = new Map<string, Node>();
  for (const stmt of statements) for (const name of declaredNames(stmt)) owner.set(name, stmt);
  const plugins: VitePluginSource[] = [];
  const needed = new Set<Node>();
  const queue: string[] = [];
  for (const el of (list["elements"] as Node[]) ?? []) {
    if (!el || el.type === "SpreadElement") continue;
    let call = el;
    while (call.type === "CallExpression" && /^(?:as\w*Plugin|definePlugin)$/.test(String((call["callee"] as Node)["name"] ?? "")) && Array.isArray(call["arguments"]) && isNode(call["arguments"][0])) {
      call = call["arguments"][0] as Node;
    }
    const callee = call.type === "CallExpression" ? (call["callee"] as Node) : call;
    const name = callee.type === "Identifier" ? String(callee["name"]) : undefined;
    if (!name) continue;
    const decl = owner.get(name);
    const from = decl?.type === "ImportDeclaration" ? String((decl["source"] as Node)["value"]) : undefined;
    plugins.push({ name, code: configText.slice(call.start, call.end), ...(from ? { from } : {}) });
    for (const dep of referencedNames(call)) queue.push(dep);
  }
  const seen = new Set<string>();
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const stmt = owner.get(name);
    if (!stmt || needed.has(stmt)) continue;
    const from = stmt.type === "ImportDeclaration" ? String((stmt["source"] as Node)["value"]) : "";
    if (from === "wxt" || from.startsWith("wxt/") || from.startsWith("@wxt-dev/")) continue;
    needed.add(stmt);
    for (const dep of referencedNames(stmt)) queue.push(dep);
  }
  return { plugins, preamble: statements.filter((s) => needed.has(s)).map((s) => configText.slice(s.start, s.end)) };
}

/** What a plugin probably does, from its name alone; said as a guess. */
export function vitePluginHint(name: string): string {
  if (/json/i.test(name)) return "by its name it reads or rewrites JSON files, so imports of those files may fail or ship differently";
  if (/(compress|minif|pack|locale)/i.test(name)) return "by its name it changes how files are packed, so output size can differ";
  if (/(svg|image|asset|icon|font)/i.test(name)) return "by its name it handles images or other assets, so those files may be missing or unprocessed";
  if (/(env|define|replace|inject)/i.test(name)) return "by its name it injects build-time values, so those values may be missing";
  return "it runs during the Vite build, so whatever it changes in your files is missing from the extkit build";
}
