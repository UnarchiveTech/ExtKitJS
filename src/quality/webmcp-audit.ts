// Static AST-based security audit for W3C WebMCP (`defineAgentTool`) registrations.
// Uses `oxc-parser` so nested objects, generics, and comments cannot fool the check.
import { parseSync } from "oxc-parser";
import type { AuditFinding } from "./index";

export interface WebMcpToolAuditRecord {
  file: string;
  line: number;
  name?: string;
  description?: string;
  hasInputSchema: boolean;
  inputSchema?: Record<string, unknown>;
  annotations: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    consequentialHint?: boolean;
    openWorldHint?: boolean;
    untrustedContentHint?: boolean;
  };
  hasUserInteractionGuard: boolean;
  hasNetworkCall: boolean;
  hasMutatingFetchMethod: boolean;
  readsDomContent: boolean;
}

const VALID_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const DESTRUCTIVE_NAME_RE = /(?:^|[_.-])(delete|remove|destroy|purge|drop|wipe|clear|reset|send|submit|post|publish|purchase|pay|transfer|revoke|overwrite|unsubscribe)(?:$|[_.-])/i;
const MUTATING_FETCH_RE = /\bmethod\s*:\s*["'`](POST|PUT|DELETE|PATCH)["'`]/i;
const NETWORK_CALL_RE = /\b(fetch\s*\(|new\s+XMLHttpRequest\b|new\s+WebSocket\b|sendBeacon\s*\()/;
const DOM_READ_RE = /\b(document\.(?:body|documentElement|querySelector|getElementById|title)|\.innerText\b|\.textContent\b|\.innerHTML\b)/;

interface AstNode {
  type?: string;
  start?: number;
  end?: number;
  callee?: AstNode;
  name?: string;
  arguments?: AstNode[];
  properties?: AstNode[];
  key?: AstNode;
  value?: unknown;
  raw?: string;
  elements?: AstNode[];
  expression?: AstNode;
  quasi?: unknown;
  expressions?: AstNode[];
  quasis?: Array<{ value?: { cooked?: string } }>;
  argument?: AstNode;
  operator?: string;
}

function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}

function keyNameOf(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

function literalValueOf(node: AstNode | undefined): unknown {
  if (!node) return undefined;
  if (node.type === "Literal") return node.value;
  if (node.type === "UnaryExpression" && node.operator === "-" && node.argument?.type === "Literal" && typeof node.argument.value === "number") {
    return -node.argument.value;
  }
  if (node.type === "TemplateLiteral" && (node.expressions?.length ?? 0) === 0 && node.quasis?.length === 1) {
    return node.quasis[0]?.value?.cooked;
  }
  if (node.type === "ObjectExpression") return objectValueOf(node);
  if (node.type === "ArrayExpression") {
    return (node.elements ?? []).map((el) => literalValueOf(el));
  }
  return undefined;
}

function objectValueOf(node: AstNode | undefined): Record<string, unknown> | undefined {
  if (!node || node.type !== "ObjectExpression") return undefined;
  const out: Record<string, unknown> = {};
  for (const prop of node.properties ?? []) {
    if (prop.type !== "Property") continue;
    const key = keyNameOf(prop.key);
    if (!key) continue;
    const val = literalValueOf(prop.value as AstNode | undefined);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

function walkAst(node: unknown, visit: (n: AstNode) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  const n = node as AstNode;
  if (typeof n.type === "string") visit(n);
  for (const value of Object.values(n)) {
    if (value && typeof value === "object") walkAst(value, visit);
  }
}

/**
 * Extracts `defineAgentTool({ ... })` metadata from source code using `oxc-parser`.
 */
export function extractWebMcpToolsFromSource(file: string, source: string): WebMcpToolAuditRecord[] {
  if (!source.includes("defineAgentTool")) return [];
  let program: unknown;
  try {
    program = parseSync(file, source).program;
  } catch {
    return [];
  }

  const records: WebMcpToolAuditRecord[] = [];
  walkAst(program, (node) => {
    if (node.type !== "CallExpression") return;
    if (node.callee?.type !== "Identifier" || node.callee.name !== "defineAgentTool") return;
    const arg0 = node.arguments?.[0];
    if (!arg0 || arg0.type !== "ObjectExpression") return;

    const props = new Map<string, AstNode>();
    for (const prop of arg0.properties ?? []) {
      if (prop.type !== "Property") continue;
      const key = keyNameOf(prop.key);
      if (key && prop.value && typeof prop.value === "object") props.set(key, prop.value as AstNode);
    }

    const nameVal = literalValueOf(props.get("name"));
    const descVal = literalValueOf(props.get("description"));
    const schemaNode = props.get("inputSchema");
    const inputSchema = objectValueOf(schemaNode);
    const annObj = objectValueOf(props.get("annotations")) ?? {};
    const execNode = props.get("execute");
    const execSrc =
      execNode && typeof execNode.start === "number" && typeof execNode.end === "number"
        ? source.slice(execNode.start, execNode.end)
        : "";

    records.push({
      file: file.replaceAll("\\", "/"),
      line: lineOf(source, node.start ?? 0),
      ...(typeof nameVal === "string" ? { name: nameVal } : {}),
      ...(typeof descVal === "string" ? { description: descVal } : {}),
      hasInputSchema: Boolean(schemaNode),
      ...(inputSchema ? { inputSchema } : {}),
      annotations: {
        ...(typeof annObj.readOnlyHint === "boolean" ? { readOnlyHint: annObj.readOnlyHint } : {}),
        ...(typeof annObj.destructiveHint === "boolean" ? { destructiveHint: annObj.destructiveHint } : {}),
        ...(typeof annObj.consequentialHint === "boolean" ? { consequentialHint: annObj.consequentialHint } : {}),
        ...(typeof annObj.openWorldHint === "boolean" ? { openWorldHint: annObj.openWorldHint } : {}),
        ...(typeof annObj.untrustedContentHint === "boolean"
          ? { untrustedContentHint: annObj.untrustedContentHint }
          : {}),
      },
      hasUserInteractionGuard: execSrc.includes("requestUserInteraction"),
      hasNetworkCall: NETWORK_CALL_RE.test(execSrc),
      hasMutatingFetchMethod: MUTATING_FETCH_RE.test(execSrc),
      readsDomContent: DOM_READ_RE.test(execSrc),
    });
  });

  return records;
}

/**
 * Scans `srcDir` for `defineAgentTool(...)` calls and returns structured tool audit records.
 */
export async function inspectAgentToolRecords(srcDir: string): Promise<WebMcpToolAuditRecord[]> {
  const out: WebMcpToolAuditRecord[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}");
  for await (const rel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    const norm = rel.replaceAll("\\", "/");
    if (norm.startsWith("dist/") || norm.includes("node_modules/") || /(^|\/)(tests?|__tests__|__mocks__)\//.test(norm)) {
      continue;
    }
    const text = await Bun.file(`${srcDir}/${rel}`).text();
    out.push(...extractWebMcpToolsFromSource(norm, text));
  }
  return out;
}

/**
 * Evaluates static security and schema hygiene rules for discovered WebMCP tools.
 */
export function auditWebMcpTools(records: WebMcpToolAuditRecord[]): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const seenNames = new Map<string, string>();

  for (const tool of records) {
    const loc = `${tool.file}:${tool.line}`;
    const label = tool.name ? `"${tool.name}"` : "WebMCP tool";

    if (tool.name !== undefined) {
      if (!VALID_TOOL_NAME.test(tool.name)) {
        findings.push({
          level: "error",
          code: "WEBMCP_INVALID_NAME",
          file: loc,
          message: `WebMCP tool ${label} has an invalid name; must be 1-128 chars matching [A-Za-z0-9_.-].`,
        });
      }
      const prev = seenNames.get(tool.name);
      if (prev) {
        findings.push({
          level: "error",
          code: "WEBMCP_DUPLICATE_NAME",
          file: loc,
          message: `WebMCP tool ${label} is registered more than once (already in ${prev}).`,
        });
      } else {
        seenNames.set(tool.name, loc);
      }
    }

    if (!tool.description || tool.description.trim().length < 10) {
      findings.push({
        level: "warn",
        code: "WEBMCP_MISSING_DESCRIPTION",
        file: loc,
        message: `WebMCP tool ${label} has a missing or very short description; agents rely on it to pick the tool safely.`,
      });
    }

    if (!tool.hasInputSchema) {
      findings.push({
        level: "warn",
        code: "WEBMCP_MISSING_SCHEMA",
        file: loc,
        message: `WebMCP tool ${label} omits \`inputSchema\`; agents may pass unexpected arguments.`,
      });
    }

    const isDestructive =
      tool.annotations.destructiveHint === true ||
      tool.annotations.consequentialHint === true ||
      tool.hasMutatingFetchMethod ||
      (tool.name ? DESTRUCTIVE_NAME_RE.test(tool.name) : false);

    if (isDestructive && tool.annotations.readOnlyHint !== true && !tool.hasUserInteractionGuard) {
      findings.push({
        level: "warn",
        code: "WEBMCP_DESTRUCTIVE_NO_GUARD",
        file: loc,
        message: `WebMCP tool ${label} appears destructive or consequential but does not call \`requestUserInteraction()\` to confirm with the user.`,
      });
    }

    if (
      isDestructive &&
      tool.inputSchema &&
      tool.inputSchema.type === "object" &&
      tool.inputSchema.additionalProperties !== false
    ) {
      findings.push({
        level: "warn",
        code: "WEBMCP_UNSTRICT_SCHEMA",
        file: loc,
        message: `WebMCP tool ${label} is consequential/destructive but its \`inputSchema\` does not set \`additionalProperties: false\`.`,
      });
    }

    if (tool.hasNetworkCall && tool.annotations.openWorldHint !== true && tool.annotations.consequentialHint !== true) {
      findings.push({
        level: "warn",
        code: "WEBMCP_NETWORK_NO_HINT",
        file: loc,
        message: `WebMCP tool ${label} makes network requests without \`annotations.openWorldHint: true\` or \`annotations.consequentialHint: true\`.`,
      });
    }

    if (tool.readsDomContent && tool.annotations.untrustedContentHint !== true) {
      findings.push({
        level: "info",
        code: "WEBMCP_UNTRUSTED_OUTPUT_NO_HINT",
        file: loc,
        message: `WebMCP tool ${label} reads page DOM content without \`annotations.untrustedContentHint: true\` (prompt-injection signal).`,
      });
    }
  }

  return findings;
}

/** Validates a JSON value against a subset of JSON Schema Draft-07/2020-12 sufficient for WebMCP tool I/O. */
export function validateJsonSchemaValue(
  schema: Record<string, unknown>,
  value: unknown,
  path = "$",
): string[] {
  const errors: string[] = [];
  const expectedType = schema.type;

  const actualType =
    value === null
      ? "null"
      : Array.isArray(value)
        ? "array"
        : typeof value === "number" && Number.isInteger(value)
          ? "integer"
          : typeof value;

  if (typeof expectedType === "string") {
    const matches =
      expectedType === actualType ||
      (expectedType === "number" && actualType === "integer");
    if (!matches) {
      errors.push(`${path}: expected ${expectedType}, got ${actualType}`);
      return errors;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((e) => Object.is(e, value))) {
    errors.push(`${path}: value ${JSON.stringify(value)} is not in enum ${JSON.stringify(schema.enum)}`);
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [];
    for (const key of required) {
      if (!(key in obj)) errors.push(`${path}.${key}: missing required property`);
    }
    const properties =
      schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, Record<string, unknown>>)
        : {};
    for (const [k, v] of Object.entries(obj)) {
      if (k in properties) {
        errors.push(...validateJsonSchemaValue(properties[k]!, v, `${path}.${k}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${k}: unexpected property (additionalProperties is false)`);
      }
    }
  }

  if (Array.isArray(value) && schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
    value.forEach((item, idx) => {
      errors.push(...validateJsonSchemaValue(schema.items as Record<string, unknown>, item, `${path}[${idx}]`));
    });
  }

  return errors;
}
