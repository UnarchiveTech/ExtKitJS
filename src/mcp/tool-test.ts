// `extkit mcp-test`: validates an extension's W3C WebMCP (`defineAgentTool`) tools — statically via AST &
// JSON Schema checks (`--static`), or inside a real browser against a target page.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launchExtensionBrowser } from "../browsers/browser";
import { WebDriverBiDiClient } from "../browsers/bidi";
import {
  auditWebMcpTools,
  inspectAgentToolRecords,
  validateJsonSchemaValue,
  type WebMcpToolAuditRecord,
} from "../quality/webmcp-audit";
import type { AuditFinding } from "../quality";
import type { BrowserTarget } from "../types";

export interface McpToolTestOptions {
  rootDir?: string | undefined;
  outDir?: string | undefined;
  browser?: BrowserTarget | undefined;
  url?: string | undefined;
  /** Static AST + schema check only (no browser launched). */
  staticOnly?: boolean | undefined;
  /** Invoke a specific tool by name (real-browser mode). */
  call?: string | undefined;
  /** JSON input object passed to `--call`. */
  input?: Record<string, unknown> | undefined;
  headed?: boolean | undefined;
}

export interface McpDiscoveredToolSummary {
  name: string;
  file?: string;
  description?: string;
  hasInputSchema: boolean;
  schemaValid: boolean;
  schemaErrors: string[];
  annotations?: WebMcpToolAuditRecord["annotations"];
}

export interface McpToolTestReport {
  ok: boolean;
  mode: "static" | "browser";
  srcDir: string;
  url?: string;
  tools: McpDiscoveredToolSummary[];
  findings: AuditFinding[];
  callResult?: {
    name: string;
    ok: boolean;
    durationMs: number;
    output?: unknown;
    error?: string;
  };
  notes: string[];
}

function validateSchemaDefinition(schema: Record<string, unknown> | undefined): string[] {
  if (!schema) return [];
  const errors: string[] = [];
  const validTypes = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
  if (schema.type !== undefined && (typeof schema.type !== "string" || !validTypes.has(schema.type))) {
    errors.push(`inputSchema.type must be a valid JSON Schema type, got ${JSON.stringify(schema.type)}`);
  }
  if (schema.properties !== undefined) {
    if (!schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties)) {
      errors.push("inputSchema.properties must be an object");
    } else {
      for (const [k, v] of Object.entries(schema.properties as Record<string, unknown>)) {
        if (!v || typeof v !== "object" || Array.isArray(v)) {
          errors.push(`inputSchema.properties.${k} must be an object`);
        }
      }
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || !schema.required.every((r) => typeof r === "string")) {
      errors.push("inputSchema.required must be an array of strings");
    } else if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
      const props = schema.properties as Record<string, unknown>;
      for (const req of schema.required) {
        if (!(req in props)) errors.push(`inputSchema.required references unknown property "${req}"`);
      }
    }
  }
  return errors;
}

/**
 * Discovers, audits, and optionally invokes WebMCP tools registered by an extension.
 */
export async function runMcpToolTest(
  srcDir: string,
  options: McpToolTestOptions = {},
): Promise<McpToolTestReport> {
  const absSrc = resolve(srcDir);
  const records = await inspectAgentToolRecords(absSrc);
  const findings = auditWebMcpTools(records);
  const notes: string[] = [];

  const tools: McpDiscoveredToolSummary[] = records.map((r) => {
    const schemaErrors = validateSchemaDefinition(r.inputSchema);
    return {
      name: r.name ?? "<unnamed>",
      file: `${r.file}:${r.line}`,
      ...(r.description ? { description: r.description } : {}),
      hasInputSchema: r.hasInputSchema,
      schemaValid: schemaErrors.length === 0,
      schemaErrors,
      annotations: r.annotations,
    };
  });

  if (options.staticOnly) {
    let callResult: McpToolTestReport["callResult"];
    if (options.call) {
      const target = records.find((r) => r.name === options.call);
      if (!target) {
        callResult = { name: options.call, ok: false, durationMs: 0, error: `Tool "${options.call}" not found in source.` };
      } else if (target.inputSchema) {
        const errs = validateJsonSchemaValue(target.inputSchema, options.input ?? {});
        callResult = {
          name: options.call,
          ok: errs.length === 0,
          durationMs: 0,
          ...(errs.length > 0 ? { error: errs.join("; ") } : { output: "input matches schema (static check)" }),
        };
      } else {
        callResult = { name: options.call, ok: true, durationMs: 0, output: "no inputSchema declared (static check)" };
      }
    }
    const hasErrors =
      findings.some((f) => f.level === "error") ||
      tools.some((t) => !t.schemaValid) ||
      callResult?.ok === false;
    return { ok: !hasErrors, mode: "static", srcDir: absSrc, tools, findings, ...(callResult ? { callResult } : {}), notes };
  }

  // Real-browser mode
  if (!options.outDir) {
    notes.push("No built outDir provided; ran static WebMCP checks only.");
    const hasErrors = findings.some((f) => f.level === "error") || tools.some((t) => !t.schemaValid);
    return { ok: !hasErrors, mode: "static", srcDir: absSrc, tools, findings, notes };
  }

  const browser = options.browser ?? "chrome";
  const url = options.url ?? "about:blank";
  const profileDir = await mkdtemp(join(tmpdir(), "extkit-mcptest-"));
  let launched: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  let client: WebDriverBiDiClient | undefined;
  let callResult: McpToolTestReport["callResult"];

  try {
    launched = await launchExtensionBrowser(options.outDir, options.outDir, browser, undefined, {
      profileDir,
      ...(options.headed ? {} : { headless: true }),
    });
    if (!launched?.debugPort) throw new Error(`Could not launch ${browser} with ${options.outDir}`);
    const targetRes = await fetch(`http://127.0.0.1:${launched.debugPort}/json/new?${encodeURIComponent(url)}`, {
      method: "PUT",
    });
    const pageTarget = (await targetRes.json()) as { webSocketDebuggerUrl?: string };
    if (!pageTarget.webSocketDebuggerUrl) throw new Error("Browser did not expose a page debugging socket.");

    client = await WebDriverBiDiClient.connect(pageTarget.webSocketDebuggerUrl, 5000);
    await Bun.sleep(600);

    const probe = await client.send<{ result?: { value?: { supported: boolean; tools: Array<{ name?: string; description?: string; inputSchema?: Record<string, unknown> }> } } }>(
      "Runtime.evaluate",
      {
        expression: `(async () => {
          const ctx = document.modelContext || navigator.modelContext;
          if (!ctx || typeof ctx.getTools !== "function") return { supported: false, tools: [] };
          const list = (await ctx.getTools()) || [];
          return {
            supported: true,
            tools: list.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
          };
        })()`,
        awaitPromise: true,
        returnByValue: true,
      },
    );

    const live = probe.result?.value;
    if (!live?.supported) {
      notes.push("Browser did not expose document.modelContext / navigator.modelContext on this page; reported static tool definitions instead.");
    } else {
      for (const lt of live.tools) {
        if (!lt.name) continue;
        if (!tools.some((t) => t.name === lt.name)) {
          const errs = validateSchemaDefinition(lt.inputSchema);
          tools.push({
            name: lt.name,
            ...(lt.description ? { description: lt.description } : {}),
            hasInputSchema: Boolean(lt.inputSchema),
            schemaValid: errs.length === 0,
            schemaErrors: errs,
          });
        }
      }
      if (options.call) {
        const started = performance.now();
        const callExpr = `(async () => {
          const ctx = document.modelContext || navigator.modelContext;
          const name = ${JSON.stringify(options.call)};
          const input = ${JSON.stringify(options.input ?? {})};
          if (typeof ctx.executeTool === "function") {
            try { return { ok: true, output: await ctx.executeTool(name, input) }; }
            catch (err) {
              if (!(err instanceof TypeError) || !/parameter 1 is not of type/.test(err.message)) {
                return { ok: false, error: String(err) };
              }
            }
          }
          const list = (await ctx.getTools()) || [];
          const found = list.find((t) => t && t.name === name);
          if (!found) return { ok: false, error: "Tool not registered on page: " + name };
          if (typeof ctx.executeTool === "function") return { ok: true, output: await ctx.executeTool(found, input) };
          if (typeof found.execute === "function") return { ok: true, output: await found.execute(input) };
          return { ok: false, error: "No execute method available for tool: " + name };
        })()`;
        const res = await client.send<{ result?: { value?: { ok: boolean; output?: unknown; error?: string } } }>(
          "Runtime.evaluate",
          { expression: callExpr, awaitPromise: true, returnByValue: true },
        );
        const val = res.result?.value;
        callResult = {
          name: options.call,
          ok: Boolean(val?.ok),
          durationMs: Math.round((performance.now() - started) * 100) / 100,
          ...(val?.output !== undefined ? { output: val.output } : {}),
          ...(val?.error ? { error: val.error } : {}),
        };
      }
    }
  } finally {
    client?.close();
    launched?.kill();
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }

  const hasErrors =
    findings.some((f) => f.level === "error") ||
    tools.some((t) => !t.schemaValid) ||
    callResult?.ok === false;
  return {
    ok: !hasErrors,
    mode: "browser",
    srcDir: absSrc,
    url,
    tools,
    findings,
    ...(callResult ? { callResult } : {}),
    notes,
  };
}

export function formatMcpToolTestReport(report: McpToolTestReport): string {
  const lines = [`ExtKit WebMCP Test (${report.mode}, ${report.tools.length} tool${report.tools.length === 1 ? "" : "s"})`];
  if (report.url) lines.push(`  url: ${report.url}`);
  for (const t of report.tools) {
    const status = t.schemaValid ? "ok" : "INVALID";
    lines.push(`  [${status}] ${t.name}${t.file ? ` (${t.file})` : ""}`);
    if (t.description) lines.push(`    ${t.description}`);
    for (const err of t.schemaErrors) lines.push(`    schema error: ${err}`);
  }
  if (report.callResult) {
    const c = report.callResult;
    lines.push(`  call ${c.name}: ${c.ok ? "ok" : "FAILED"} (${c.durationMs} ms)`);
    if (c.output !== undefined) lines.push(`    output: ${typeof c.output === "string" ? c.output : JSON.stringify(c.output)}`);
    if (c.error) lines.push(`    error:  ${c.error}`);
  }
  if (report.findings.length > 0) {
    lines.push(`  audit findings (${report.findings.length}):`);
    for (const f of report.findings) {
      lines.push(`    ${f.level} ${f.code}${f.file ? ` (${f.file})` : ""}: ${f.message}`);
    }
  }
  for (const n of report.notes) lines.push(`  note: ${n}`);
  return lines.join("\n");
}
