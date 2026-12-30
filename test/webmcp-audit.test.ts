import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditWebMcpTools,
  extractWebMcpToolsFromSource,
  validateJsonSchemaValue,
} from "../src/quality/webmcp-audit";
import { formatMcpToolTestReport, runMcpToolTest } from "../src/mcp/tool-test";
import { auditExtension } from "../src/quality";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "extkit-webmcp-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("WebMCP static security audit", () => {
  test("flags destructive tools missing confirmation guard and strict schema", () => {
    const src = `
      defineAgentTool<{ id: string }>({
        name: "delete_item",
        description: "Delete a saved item permanently",
        inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        async execute(args) {
          await fetch("https://api.example.com/items/" + args.id, { method: "DELETE" });
          return { deleted: true };
        },
      });
    `;
    const records = extractWebMcpToolsFromSource("entrypoints/content.ts", src);
    expect(records.length).toBe(1);
    const findings = auditWebMcpTools(records);
    const codes = findings.map((f) => f.code);
    expect(codes).toContain("WEBMCP_DESTRUCTIVE_NO_GUARD");
    expect(codes).toContain("WEBMCP_UNSTRICT_SCHEMA");
    expect(codes).toContain("WEBMCP_NETWORK_NO_HINT");
  });

  test("passes a well-annotated guarded tool with no warnings", () => {
    const src = `
      defineAgentTool({
        name: "delete_item",
        description: "Delete a saved item after user confirmation",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        annotations: { destructiveHint: true, openWorldHint: true },
        async execute(args, ctx) {
          return ctx?.requestUserInteraction?.(() => fetch("https://api.example.com/" + args.id, { method: "DELETE" }));
        },
      });
    `;
    const findings = auditWebMcpTools(extractWebMcpToolsFromSource("tool.ts", src));
    expect(findings.filter((f) => f.level !== "info")).toEqual([]);
  });

  test("flags invalid names, duplicate names, missing description/schema, and DOM untrusted reads", () => {
    const src = `
      defineAgentTool({
        name: "bad name!",
        description: "hi",
        async execute() { return document.body.innerText; },
      });
      defineAgentTool({
        name: "dup.tool",
        description: "First valid description here",
        inputSchema: { type: "object", properties: {} },
        execute: () => "ok",
      });
      defineAgentTool({
        name: "dup.tool",
        description: "Second valid description here",
        inputSchema: { type: "object", properties: {} },
        execute: () => "ok",
      });
    `;
    const codes = auditWebMcpTools(extractWebMcpToolsFromSource("tools.ts", src)).map((f) => f.code);
    expect(codes).toContain("WEBMCP_INVALID_NAME");
    expect(codes).toContain("WEBMCP_DUPLICATE_NAME");
    expect(codes).toContain("WEBMCP_MISSING_DESCRIPTION");
    expect(codes).toContain("WEBMCP_MISSING_SCHEMA");
    expect(codes).toContain("WEBMCP_UNTRUSTED_OUTPUT_NO_HINT");
  });

  test("validates JSON Schema values including required and additionalProperties", () => {
    const schema = {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer" },
        mode: { type: "string", enum: ["fast", "deep"] },
      },
      required: ["query"],
      additionalProperties: false,
    };
    expect(validateJsonSchemaValue(schema, { query: "abc", limit: 5, mode: "fast" })).toEqual([]);
    const errs = validateJsonSchemaValue(schema, { limit: "five", mode: "bad", extra: true });
    expect(errs.some((e) => e.includes("missing required property"))).toBe(true);
    expect(errs.some((e) => e.includes("expected integer"))).toBe(true);
    expect(errs.some((e) => e.includes("not in enum"))).toBe(true);
    expect(errs.some((e) => e.includes("unexpected property"))).toBe(true);
  });

  test("wires into auditExtension and extkit mcp-test --static", async () => {
    const dir = makeDir();
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "McpApp", version: "1.0.0", description: "Test WebMCP app" } };\n`);
    await Bun.write(
      join(dir, "entrypoints", "background.ts"),
      `defineAgentTool({
        name: "search_tabs",
        description: "Search open browser tabs by title",
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
        annotations: { readOnlyHint: true },
        execute: async () => "ok",
      });\n`,
    );

    const audit = await auditExtension(dir);
    expect(audit.findings.some((f) => f.code.startsWith("WEBMCP_") && f.level === "error")).toBe(false);

    const okReport = await runMcpToolTest(dir, {
      staticOnly: true,
      call: "search_tabs",
      input: { query: "docs" },
    });
    expect(okReport.ok).toBe(true);
    expect(okReport.callResult?.ok).toBe(true);
    expect(formatMcpToolTestReport(okReport)).toContain("search_tabs");

    const badReport = await runMcpToolTest(dir, {
      staticOnly: true,
      call: "search_tabs",
      input: { wrong: 123 },
    });
    expect(badReport.ok).toBe(false);
    expect(badReport.callResult?.ok).toBe(false);
  });
});
