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

function declaredNames(stmt: Node): string[] {
  const out: string[] = [];
  const inner = stmt.type === "ExportNamedDeclaration" && isNode(stmt["declaration"]) ? (stmt["declaration"] as Node) : stmt;
  if (inner.type === "ImportDeclaration" && Array.isArray(inner["specifiers"])) {
    for (const s of inner["specifiers"] as Node[]) if (isNode(s["local"])) out.push(String((s["local"] as Node)["name"]));
  } else if (inner.type === "VariableDeclaration" && Array.isArray(inner["declarations"])) {
    for (const d of inner["declarations"] as Node[]) {
      const id = d["id"];
      if (isNode(id) && id.type === "Identifier") out.push(String(id["name"]));
    }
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
  return {
    expression: configText.slice(value.start, value.end),
    preamble: statements.filter((s) => needed.has(s)).map((s) => configText.slice(s.start, s.end)),
    droppedWxtNames: [...new Set(droppedWxtNames)],
  };
}
