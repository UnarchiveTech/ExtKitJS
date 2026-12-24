import { existsSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import pkg from "../../package.json";
import { auditExtension } from "../quality";
import { buildExtension } from "../build";
import { checkWxtProject } from "../quality/check-wxt";
import { loadConfig } from "../config";
import { runAgentLoop } from "./agent-loop";
import { sendControlCommand, sendControlCommandToAll, type ControlAction } from "../dev/control-bridge";
import { discoverEntrypoints } from "../build/entrypoints";
import type { BrowserTarget, ManifestVersion } from "../types";

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null | undefined;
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
    name: "extkit_loop",
    description:
      "Build and audit the extension in one call and return every problem as an issue with a code, a message, a file and a one-line fix. Call it again after each change until ok is true. It does not open a browser or run tests.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "Extension project directory" },
        browser: { type: "string", enum: ["chrome", "firefox", "firefox-android", "safari"] },
        manifestVersion: { type: "number", enum: [2, 3] },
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

const browserProp = { type: "string", description: "Which dev browser to act on when `extkit dev` runs several (chrome, firefox, ...), or \"all\". Default: the one started last." } as const;
const rootDirProp = { type: "string", description: "Extension project directory (the one running `extkit dev`)" } as const;

/** Control tools that need a running `extkit dev`. These two only touch the extension's own dev session. */
const CONTROL_TOOLS = [
  {
    name: "extkit_reload",
    description: "Rebuild and reload the extension in the running `extkit dev` session.",
    inputSchema: { type: "object", properties: { rootDir: rootDirProp, browser: browserProp } },
  },
  {
    name: "extkit_logs",
    description: "Read the console output collected by the running `extkit dev` session.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: rootDirProp,
        browser: browserProp,
        level: { type: "string", description: "Only entries of this level, e.g. error" },
        limit: { type: "number", description: "Most recent entries to return" },
      },
    },
  },
] as const;

/** Opt-in control tools: they act on the dev browser's page, so they are listed only when EXTKIT_MCP_ALLOW_CONTROL=1. */
const OPT_IN_CONTROL_TOOLS = [
  {
    name: "extkit_navigate",
    description: "Open a URL in the dev browser's tab. Needs EXTKIT_MCP_ALLOW_CONTROL=1.",
    inputSchema: {
      type: "object",
      properties: { rootDir: rootDirProp, browser: browserProp, url: { type: "string", description: "Address to open" } },
      required: ["url"],
    },
  },
  {
    name: "extkit_eval",
    description: "Run a JavaScript expression in the dev browser's active tab. Needs EXTKIT_MCP_ALLOW_CONTROL=1.",
    inputSchema: {
      type: "object",
      properties: { rootDir: rootDirProp, browser: browserProp, expression: { type: "string", description: "JavaScript expression" } },
      required: ["expression"],
    },
  },
] as const;

/** One browser by name, every running one for "all", the last started when none is given. */
async function sendControl(rootDir: string, action: ControlAction, payload: Record<string, unknown>, browser: unknown) {
  if (browser === "all") return sendControlCommandToAll(rootDir, action, payload);
  if (typeof browser === "string" && browser) return sendControlCommand(rootDir, action, payload, { browser });
  return sendControlCommand(rootDir, action, payload);
}

const controlAllowed = (): boolean => process.env.EXTKIT_MCP_ALLOW_CONTROL === "1";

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
      result: { tools: [...MCP_TOOLS, ...CONTROL_TOOLS, ...(controlAllowed() ? OPT_IN_CONTROL_TOOLS : [])] },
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
      } else if (name === "extkit_loop") {
        // Build and audit only: the server opens no browser and runs no shell commands.
        payload = await runAgentLoop(rootDir, { browser, manifestVersion, smoke: false, tests: false });
      } else if (name === "extkit_check_wxt") {
        payload = await checkWxtProject(rootDir);
      } else if (name === "extkit_list_entrypoints") {
        const cfg = await loadConfig(rootDir, { browser, manifestVersion });
        const entrypoints = await discoverEntrypoints(cfg.entrypointsDir);
        payload = { rootDir: cfg.rootDir, entrypointsDir: cfg.entrypointsDir, entrypoints };
      } else if (name === "extkit_reload" || name === "extkit_logs") {
        const payload2: Record<string, unknown> = {};
        if (name === "extkit_logs") {
          if (typeof args.level === "string") payload2.level = args.level;
          if (typeof args.limit === "number") payload2.limit = args.limit;
        }
        const res = await sendControl(rootDir, name === "extkit_reload" ? "reload" : "logs", payload2, args.browser);
        if (!res.ok) throw new Error(res.error ?? "The dev session refused the command.");
        payload = res.result ?? { ok: true };
      } else if (name === "extkit_navigate" || name === "extkit_eval") {
        if (!controlAllowed()) {
          throw new Error(`${name} is off. Start the server with EXTKIT_MCP_ALLOW_CONTROL=1 to allow it.`);
        }
        const isNav = name === "extkit_navigate";
        const value = args[isNav ? "url" : "expression"];
        if (typeof value !== "string" || !value) throw new Error(`${name} needs a ${isNav ? "url" : "expression"} string.`);
        const res = await sendControl(rootDir, isNav ? "navigate" : "eval", isNav ? { url: value } : { expression: value }, args.browser);
        if (!res.ok) throw new Error(res.error ?? "The dev session refused the command.");
        payload = res.result ?? { ok: true };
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
