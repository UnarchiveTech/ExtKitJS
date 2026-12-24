/**
 * Hints for the browser agent. The W3C draft (December 2026) defines `readOnlyHint`, `untrustedContentHint`,
 * `consequentialHint` and `debugging`; the other three come from earlier versions of the API and are passed along for
 * browsers that still read them.
 */
export interface AgentToolAnnotations {
  readOnlyHint?: boolean;
  /** The tool returns content from untrusted sources (page text, user data) that an agent should not obey. */
  untrustedContentHint?: boolean;
  /** Running the tool has effects beyond reading, such as sending or deleting something. */
  consequentialHint?: boolean;
  debugging?: boolean;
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
    context?: { signal?: AbortSignal | undefined } & Partial<ModelContextClient>,
  ) => Promise<TResult> | TResult;
}

export interface RegisterAgentToolOptions {
  /** Aborting the signal unregisters the tool, in every browser API shape. */
  signal?: AbortSignal | undefined;
  /** Other origins allowed to discover and run the tool (the draft's `exposedTo`); same-origin only by default. */
  exposedTo?: string[];
}

/** A tool as the December 2026 draft's `window.toolManager.registerTool()` expects it. */
interface ToolManagerTool {
  name: string;
  naturalLanguageProperties: {
    title?: string;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    annotations?: AgentToolAnnotations;
  };
  execute: (input: Record<string, unknown>, options?: { signal?: AbortSignal | undefined }) => Promise<string> | string;
}

/** `window.toolManager` from the W3C WebMCP draft: registration lives here, `document.modelContext` only lists. */
export interface WebToolManager {
  registerTool: (
    tool: ToolManagerTool,
    options?: { signal?: AbortSignal | undefined; exposedTo?: string[] },
  ) => Promise<void> | void;
}

interface ListedTool {
  name: string;
  execute?: (input?: Record<string, unknown>, options?: { signal?: AbortSignal | undefined }) => Promise<unknown> | unknown;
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
      execute: (args: never, context?: never) => Promise<string> | string;
    },
    options?: RegisterAgentToolOptions,
  ) => Promise<void> | void;
  getTools?: (options?: { fromOrigins?: string[] }) => Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>;
  executeTool?: (
    nameOrTool: string | Record<string, unknown>,
    input?: Record<string, unknown>,
    options?: { signal?: AbortSignal | undefined },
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

function getToolManager(): WebToolManager | undefined {
  const manager = (globalThis as { toolManager?: WebToolManager }).toolManager;
  return typeof manager?.registerTool === "function" ? manager : undefined;
}

/**
 * The context that lists tools (and, in the API Chrome documents today, also registered and ran them).
 * `document.modelContext` is the current entry point; `navigator.modelContext` is the older entry point.
 */
function getModelContext(): WebModelContext | undefined {
  const docCtx = (globalThis.document as (Document & { modelContext?: WebModelContext }) | undefined)
    ?.modelContext;
  if (docCtx) return docCtx;
  return (globalThis.navigator as (Navigator & { modelContext?: WebModelContext }) | undefined)
    ?.modelContext;
}

/** Tools registered through `toolManager`, which has no unregister call: aborting their controller is the only way. */
const toolControllers = new Map<string, AbortController>();
/** Controllers for tools registered by `provideAgentContext`, so `clearAgentContext` can remove them as a set. */
let contextControllers: AbortController[] = [];

/** A controller that aborts when `outer` does, and can also be aborted on its own. */
function chainedController(outer?: AbortSignal): AbortController {
  const controller = new AbortController();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller;
}

async function registerWithToolManager<TArgs, TResult>(
  manager: WebToolManager,
  tool: AgentToolDefinition<TArgs, TResult>,
  controller: AbortController,
  exposedTo?: string[],
): Promise<void> {
  const wire = toWireTool(tool, controller.signal);
  await manager.registerTool(
    {
      name: wire.name,
      naturalLanguageProperties: {
        ...(wire.title ? { title: wire.title } : {}),
        description: wire.description,
        inputSchema: wire.inputSchema,
        // The draft requires an output schema, and tools always answer with a string (JSON for objects).
        outputSchema: wire.outputSchema ?? { type: "string" },
        ...(wire.annotations ? { annotations: wire.annotations } : {}),
      },
      execute: (input, options) => wire.execute(input as TArgs, options as Record<string, unknown> | undefined),
    },
    { signal: controller.signal, ...(exposedTo ? { exposedTo } : {}) },
  );
}

function toWireTool<TArgs, TResult>(
  tool: AgentToolDefinition<TArgs, TResult>,
  signal?: AbortSignal | undefined,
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
 * Registers a W3C WebMCP tool. Uses `window.toolManager.registerTool` from the current draft when the browser has
 * it, and falls back to `registerTool` on `document.modelContext` / `navigator.modelContext` (the shape Chrome
 * documents today). `registered` is false when the browser supports neither.
 */
export async function defineAgentTool<TArgs = Record<string, unknown>, TResult = unknown>(
  tool: AgentToolDefinition<TArgs, TResult>,
  options?: RegisterAgentToolOptions,
): Promise<{ registered: boolean; tool: AgentToolDefinition<TArgs, TResult> }> {
  const wire = toWireTool(tool, options?.signal);
  const manager = getToolManager();
  if (manager) {
    const controller = chainedController(options?.signal);
    toolControllers.get(tool.name)?.abort();
    await registerWithToolManager(manager, tool, controller, options?.exposedTo);
    toolControllers.set(tool.name, controller);
    controller.signal.addEventListener(
      "abort",
      () => {
        if (toolControllers.get(tool.name) === controller) toolControllers.delete(tool.name);
      },
      { once: true },
    );
    return { registered: true, tool };
  }
  const ctx = getModelContext();
  if (ctx?.registerTool) {
    // Chrome's modelContext has no unregisterTool: aborting the signal passed to registerTool is the only way out. So
    // always hand it a signal of ours, remember it for unregisterAgentTool, and still call unregisterTool where it exists.
    const controller = chainedController(options?.signal);
    toolControllers.get(tool.name)?.abort();
    await ctx.registerTool(wire, { ...options, signal: controller.signal });
    toolControllers.set(tool.name, controller);
    controller.signal.addEventListener(
      "abort",
      () => {
        if (toolControllers.get(tool.name) === controller) toolControllers.delete(tool.name);
        void ctx.unregisterTool?.(tool.name);
      },
      { once: true },
    );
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
  options?: { signal?: AbortSignal | undefined; fromOrigins?: string[] },
): Promise<TResult | undefined> {
  assertValidToolName(name);
  // `fromOrigins` only selects which origins' tools are looked up (a tool another origin exposed to this one with
  // `exposedTo`); it is not part of the execution options.
  const { fromOrigins, ...runOptions } = options ?? {};
  const execOptions = Object.keys(runOptions).length > 0 ? runOptions : undefined;
  const ctx = getModelContext();
  if (ctx?.executeTool) {
    // Earlier builds took the tool's name; Chrome 159 takes the Tool object `getTools()` returned and rejects a string
    // with "parameter 1 is not of type 'Tool'". Try the name first, then the object.
    try {
      return (await ctx.executeTool(name, input, execOptions)) as TResult;
    } catch (err) {
      if (!(err instanceof TypeError) || !/parameter 1 is not of type/.test(err.message)) throw err;
    }
    const listed = ctx.getTools
      ? ((await ctx.getTools(fromOrigins ? { fromOrigins } : undefined)) as unknown as Array<Record<string, unknown>>)
      : [];
    const found = Array.isArray(listed) ? listed.find((t) => t?.["name"] === name) : undefined;
    if (!found) return undefined;
    return (await (execOptions ? ctx.executeTool(found, input, execOptions) : ctx.executeTool(found, input))) as TResult;
  }
  // In the current draft, tools are run through the objects `getTools()` returns.
  if (ctx?.getTools) {
    const listed = (await ctx.getTools(fromOrigins ? { fromOrigins } : undefined)) as unknown as ListedTool[];
    const found = Array.isArray(listed) ? listed.find((t) => t?.name === name) : undefined;
    if (typeof found?.execute === "function") {
      return (await found.execute(input, execOptions)) as TResult;
    }
  }
  return undefined;
}

export async function unregisterAgentTool(name: string): Promise<boolean> {
  const controller = toolControllers.get(name);
  if (controller) {
    controller.abort();
    toolControllers.delete(name);
    return true;
  }
  const ctx = getModelContext();
  if (ctx?.unregisterTool) {
    await ctx.unregisterTool(name);
    return true;
  }
  return false;
}

export async function provideAgentContext(
  tools: AgentToolDefinition<never, unknown>[],
): Promise<boolean> {
  const manager = getToolManager();
  if (manager) {
    await clearAgentContext();
    for (const t of tools) {
      const controller = new AbortController();
      await registerWithToolManager(manager, t, controller);
      contextControllers.push(controller);
    }
    return true;
  }
  const ctx = getModelContext();
  if (ctx?.provideContext) {
    await ctx.provideContext({ tools: tools.map((t) => toWireTool(t)) });
    return true;
  }
  return false;
}

export async function clearAgentContext(): Promise<boolean> {
  if (contextControllers.length > 0) {
    for (const controller of contextControllers) controller.abort();
    contextControllers = [];
    return true;
  }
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
  description?: string | undefined;
}

/** `defineAgentTool({` or `defineAgentTool<TArgs, TResult>({`; the generics are skipped, the match ends at the `{`. */
const AGENT_TOOL_CALL = /defineAgentTool\s*(?:<[\s\S]{0,400}?>\s*)?\(\s*\{/g;

/** Index just past a string literal, comment or template that starts at `i`, or `i` when none does. */
function skipLiteral(text: string, i: number): number {
  const c = text[i];
  if (c === '"' || c === "'" || c === "`") {
    let j = i + 1;
    while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
    return j + 1;
  }
  if (c === "/" && text[i + 1] === "/") {
    const nl = text.indexOf("\n", i);
    return nl < 0 ? text.length : nl;
  }
  if (c === "/" && text[i + 1] === "*") {
    const close = text.indexOf("*/", i + 2);
    return close < 0 ? text.length : close + 2;
  }
  return i;
}

/** The text between the braces of the object literal that opens at `open`, or undefined if it never closes. */
function objectBody(text: string, open: number): string | undefined {
  let depth = 0;
  for (let i = open; i < text.length; ) {
    const skipped = skipLiteral(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const c = text[i];
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
    i++;
  }
  return undefined;
}

/** `name` and `description` written as plain strings at the top level of an object body (not in nested objects). */
function topLevelStrings(body: string): { name?: string; description?: string } {
  const found: { name?: string; description?: string } = {};
  let depth = 0;
  for (let i = 0; i < body.length; ) {
    if (depth === 0 && !/[\w$]/.test(body[i - 1] ?? "")) {
      const m = /^["']?(name|description)["']?\s*:\s*(["'`])((?:\\.|(?!\2)[^\\])*)\2/.exec(body.slice(i));
      if (m) {
        const key = m[1] as "name" | "description";
        if (found[key] === undefined) found[key] = m[3]!;
        i += m[0].length;
        continue;
      }
    }
    const next = skipLiteral(body, i);
    if (next !== i) {
      i = next;
      continue;
    }
    const c = body[i];
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    i++;
  }
  return found;
}

/**
 * Inspects source files under `srcDir` for `defineAgentTool({ name, description, ... })` registrations
 * for `extkit mcp`. A call may carry type arguments (`defineAgentTool<Args>({ ... })`). Only the tool's own
 * top-level `name` and `description` are read, so a nested field called `name` is not mistaken for the tool.
 */
export async function inspectAgentTools(srcDir: string): Promise<DiscoveredAgentTool[]> {
  const tools: DiscoveredAgentTool[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx}");
  for await (const rel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    if (rel.startsWith("dist") || rel.includes("node_modules")) continue;
    const text = await Bun.file(`${srcDir}/${rel}`).text();
    for (const match of text.matchAll(AGENT_TOOL_CALL)) {
      const body = objectBody(text, match.index + match[0].length - 1);
      const props = body === undefined ? {} : topLevelStrings(body);
      if (props.name) {
        tools.push({
          file: rel.replaceAll("\\", "/"),
          name: props.name,
          ...(props.description ? { description: props.description } : {}),
        });
      }
    }
  }
  return tools;
}
