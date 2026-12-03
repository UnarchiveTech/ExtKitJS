export interface AgentToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ModelContextClient {
  requestUserInteraction: <T = unknown>(callback: () => Promise<T> | T) => Promise<T>;
}

export interface AgentToolDefinition<TArgs = Record<string, unknown>, TResult = unknown> {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: AgentToolAnnotations;
  execute: (
    args: TArgs,
    context?: { signal?: AbortSignal } & Partial<ModelContextClient>,
  ) => Promise<TResult> | TResult;
}

export interface RegisterAgentToolOptions {
  signal?: AbortSignal;
  exposedTo?: string[];
}

export interface WebModelContext {
  registerTool: (
    tool: {
      name: string;
      title?: string;
      description: string;
      inputSchema: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
      annotations?: AgentToolAnnotations;
      execute: (args: any, context?: any) => Promise<string> | string;
    },
    options?: RegisterAgentToolOptions,
  ) => Promise<void> | void;
  getTools?: (options?: { fromOrigins?: string[] }) => Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>;
  executeTool?: (
    name: string,
    input?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<unknown>;
  unregisterTool?: (name: string) => Promise<void> | void;
  provideContext?: (options: { tools: Array<Record<string, unknown>> }) => Promise<void> | void;
  clearContext?: () => Promise<void> | void;
}

const VALID_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

function assertValidToolName(name: string): void {
  if (!VALID_TOOL_NAME.test(name)) {
    throw new Error(
      `Invalid WebMCP tool name "${name}": must be 1-128 chars matching [A-Za-z0-9_.-].`,
    );
  }
}

function getModelContext(): WebModelContext | undefined {
  const docCtx = (globalThis.document as (Document & { modelContext?: WebModelContext }) | undefined)
    ?.modelContext;
  if (docCtx) return docCtx;
  return (globalThis.navigator as (Navigator & { modelContext?: WebModelContext }) | undefined)
    ?.modelContext;
}

function toWireTool<TArgs, TResult>(
  tool: AgentToolDefinition<TArgs, TResult>,
  signal?: AbortSignal,
) {
  assertValidToolName(tool.name);
  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    execute: async (args: TArgs, hostContext?: Record<string, unknown>) => {
      const mergedCtx = {
        ...(hostContext ?? {}),
        ...(signal ? { signal } : {}),
      };
      const res = await tool.execute(args, mergedCtx);
      return typeof res === "string" ? res : JSON.stringify(res);
    },
  };
}

/**
 * Registers a W3C WebMCP tool via `document.modelContext.registerTool`
 * (with fallback to legacy `navigator.modelContext`).
 */
export async function defineAgentTool<TArgs = Record<string, unknown>, TResult = unknown>(
  tool: AgentToolDefinition<TArgs, TResult>,
  options?: RegisterAgentToolOptions,
): Promise<{ registered: boolean; tool: AgentToolDefinition<TArgs, TResult> }> {
  const wire = toWireTool(tool, options?.signal);
  const ctx = getModelContext();
  if (ctx?.registerTool) {
    await (options ? ctx.registerTool(wire, options) : ctx.registerTool(wire));
    if (options?.signal && ctx.unregisterTool) {
      const unregister = () => {
        void ctx.unregisterTool?.(tool.name);
      };
      if (options.signal.aborted) {
        unregister();
      } else {
        options.signal.addEventListener("abort", unregister, { once: true });
      }
    }
    return { registered: true, tool };
  }
  return { registered: false, tool };
}

export async function getAgentTools(options?: {
  fromOrigins?: string[];
}): Promise<Array<Record<string, unknown>>> {
  const ctx = getModelContext();
  if (ctx?.getTools) {
    return (await ctx.getTools(options)) ?? [];
  }
  return [];
}

export async function executeAgentTool<TResult = unknown>(
  name: string,
  input: Record<string, unknown> = {},
  options?: { signal?: AbortSignal },
): Promise<TResult | undefined> {
  assertValidToolName(name);
  const ctx = getModelContext();
  if (ctx?.executeTool) {
    return (await ctx.executeTool(name, input, options)) as TResult;
  }
  return undefined;
}

export async function unregisterAgentTool(name: string): Promise<boolean> {
  const ctx = getModelContext();
  if (ctx?.unregisterTool) {
    await ctx.unregisterTool(name);
    return true;
  }
  return false;
}

export async function provideAgentContext(
  tools: AgentToolDefinition<any, any>[],
): Promise<boolean> {
  const ctx = getModelContext();
  if (ctx?.provideContext) {
    await ctx.provideContext({ tools: tools.map((t) => toWireTool(t)) });
    return true;
  }
  return false;
}

export async function clearAgentContext(): Promise<boolean> {
  const ctx = getModelContext();
  if (ctx?.clearContext) {
    await ctx.clearContext();
    return true;
  }
  return false;
}

export interface DiscoveredAgentTool {
  file: string;
  name: string;
  description?: string;
}

/**
 * Inspects source files under `srcDir` for `defineAgentTool({ name, description, ... })`
 * registrations for `bunext mcp`.
 */
export async function inspectAgentTools(srcDir: string): Promise<DiscoveredAgentTool[]> {
  const tools: DiscoveredAgentTool[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx}");
  for await (const rel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    if (rel.startsWith("dist") || rel.includes("node_modules")) continue;
    const text = await Bun.file(`${srcDir}/${rel}`).text();
    for (const match of text.matchAll(
      /defineAgentTool\s*\(\s*\{[\s\S]*?name\s*:\s*["'`]([^"'`]+)["'`](?:[\s\S]*?description\s*:\s*["'`]([^"'`]+)["'`])?/g,
    )) {
      if (match[1]) {
        tools.push({
          file: rel.replaceAll("\\", "/"),
          name: match[1],
          ...(match[2] ? { description: match[2] } : {}),
        });
      }
    }
  }
  return tools;
}
