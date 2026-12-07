import { existsSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import pkg from "../package.json";
import { auditExtension } from "./audit";
import { buildExtension } from "./build";
import { checkWxtProject } from "./check";
import { loadConfig } from "./config";
import { discoverEntrypoints } from "./entrypoints";
import type { BrowserTarget, ManifestVersion } from "./types";

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const MCP_TOOLS = [
  {
    name: "extkit_build",
    description: "Build a browser extension with extkit for Chrome, Firefox, Firefox Android, or Safari.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "Extension project directory" },
        browser: {
          type: "string",
          enum: ["chrome", "firefox", "firefox-android", "safari"],
          description: "Target browser",
        },
        manifestVersion: { type: "number", enum: [2, 3], description: "Manifest version" },
      },
    },
  },
  {
    name: "extkit_audit",
    description: "Audit extension permissions, CSP eval blockers, and mobile compatibility.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "Extension project directory" },
        browser: {
          type: "string",
          enum: ["chrome", "firefox", "firefox-android", "safari"],
        },
        manifestVersion: { type: "number", enum: [2, 3] },
        prevManifestPath: { type: "string", description: "Optional previous manifest.json path" },
      },
    },
  },
  {
    name: "extkit_check_wxt",
    description: "Scan an existing WXT repository for migration readiness and Vite-only blockers.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "WXT project directory" },
      },
    },
  },
  {
    name: "extkit_list_entrypoints",
    description: "Discover extension entrypoints and extracted oxc-parser metadata.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "Extension project directory" },
        browser: {
          type: "string",
          enum: ["chrome", "firefox", "firefox-android", "safari"],
        },
        manifestVersion: { type: "number", enum: [2, 3] },
      },
    },
  },
] as const;

export async function handleMcpRequest(
  req: McpJsonRpcRequest,
  defaultRootDir = process.cwd(),
): Promise<McpJsonRpcResponse | null> {
  if (req.method === "notifications/initialized" || req.id === undefined) {
    return null;
  }

  const id = req.id ?? null;

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "extkitjs", version: pkg.version },
      },
    };
  }

  if (req.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (req.method === "tools/call") {
    const params = req.params ?? {};
    const name = String(params.name ?? "");
    const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
    const canonical = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
    const allowedRoots = [
      defaultRootDir,
      ...(process.env.EXTKIT_MCP_ROOTS
        ?.split(process.platform === "win32" ? ";" : ":")
        .map((s) => s.trim())
        .filter(Boolean) ?? []),
    ].map(canonical);
    const isWithinTrustedRoot = (target: string): boolean => {
      const resolvedTarget = canonical(target);
      return allowedRoots.some(
        (root) => resolvedTarget === root || resolvedTarget.startsWith(root + sep),
      );
    };

    const rootDir = resolve(typeof args.rootDir === "string" ? args.rootDir : defaultRootDir);
    if (!isWithinTrustedRoot(rootDir)) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: `Access denied: rootDir "${rootDir}" is outside trusted MCP workspace roots.`,
            },
          ],
        },
      };
    }
    const prevManifestPath =
      typeof args.prevManifestPath === "string" ? resolve(args.prevManifestPath) : undefined;
    if (prevManifestPath && !isWithinTrustedRoot(prevManifestPath)) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: `Access denied: prevManifestPath "${prevManifestPath}" is outside trusted MCP workspace roots.`,
            },
          ],
        },
      };
    }
    const browser = args.browser as BrowserTarget | undefined;
    const manifestVersion = args.manifestVersion as ManifestVersion | undefined;

    try {
      let payload: unknown;
      if (name === "extkit_build") {
        payload = await buildExtension(rootDir, { browser, manifestVersion });
      } else if (name === "extkit_audit") {
        payload = await auditExtension(rootDir, {
          browser,
          manifestVersion,
          prevManifestPath,
        });
      } else if (name === "extkit_check_wxt") {
        payload = await checkWxtProject(rootDir);
      } else if (name === "extkit_list_entrypoints") {
        const cfg = await loadConfig(rootDir, { browser, manifestVersion });
        const entrypoints = await discoverEntrypoints(cfg.entrypointsDir);
        payload = { rootDir: cfg.rootDir, entrypointsDir: cfg.entrypointsDir, entrypoints };
      } else {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Unknown tool: ${name}` }],
          },
        };
      }

      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

/**
 * Runs a line-delimited JSON-RPC 2.0 MCP server over stdin/stdout (`extkit mcp --serve`).
 */
export async function startMcpServer(defaultRootDir = process.cwd()): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    let newlineIdx: number;
    while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (!line) continue;
      try {
        const req = JSON.parse(line) as McpJsonRpcRequest;
        const res = await handleMcpRequest(req, defaultRootDir);
        if (res) {
          process.stdout.write(`${JSON.stringify(res)}\n`);
        }
      } catch (err) {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: err instanceof Error ? err.message : "Parse error" },
          })}\n`,
        );
      }
    }
  }
}
