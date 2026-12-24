/**
 * WebMCP against the two API shapes in the wild: the December 2026 W3C draft (`window.toolManager.registerTool`
 * plus a list-only `document.modelContext`) and the `modelContext` registration API Chrome documents (`modelContext.registerTool/executeTool/...`).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  clearAgentContext,
  defineAgentTool,
  executeAgentTool,
  getAgentTools,
  provideAgentContext,
  unregisterAgentTool,
} from "../src/runtime/webmcp";

const g = globalThis as Record<string, unknown>;
const saved = { toolManager: g["toolManager"], document: g["document"] };

type Registered = { tool: any; options: any; signal?: AbortSignal | undefined };

/** A fake of the draft's ToolManager + ModelContext; aborting a tool's signal removes it, as in the spec. */
function installDraftApi() {
  const live = new Map<string, Registered>();
  const calls: Registered[] = [];
  g["toolManager"] = {
    registerTool(tool: any, options: any = {}) {
      if (live.has(tool.name)) throw new Error("InvalidStateError: duplicate tool name");
      const entry = { tool, options, signal: options.signal as AbortSignal | undefined };
      live.set(tool.name, entry);
      calls.push(entry);
      options.signal?.addEventListener("abort", () => live.delete(tool.name), { once: true });
    },
  };
  g["document"] = {
    modelContext: {
      getTools: () =>
        [...live.values()].map(({ tool }) => ({
          name: tool.name,
          ...tool.naturalLanguageProperties,
          execute: (input: unknown, opts: unknown) => tool.execute(input, opts),
        })),
    },
  };
  return { live, calls };
}

beforeEach(() => {
  g["toolManager"] = undefined;
  g["document"] = undefined;
});
afterEach(async () => {
  // Module state outlives a test, so remove everything a test may have registered.
  await clearAgentContext();
  for (const name of ["echo", "ctx", "a", "b", "c"]) await unregisterAgentTool(name);
  g["toolManager"] = saved.toolManager;
  g["document"] = saved.document;
});

const echo = {
  name: "echo",
  title: "Echo",
  description: "Returns its input",
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
  annotations: { readOnlyHint: true, untrustedContentHint: true },
  execute: (args: { q?: string }) => ({ heard: args.q }),
};

describe("current draft: window.toolManager", () => {
  test("registers with naturalLanguageProperties, a required output schema and a signal", async () => {
    const { live } = installDraftApi();
    const res = await defineAgentTool(echo);
    expect(res.registered).toBe(true);
    const { tool, options } = live.get("echo")!;
    expect(tool.name).toBe("echo");
    expect(tool.naturalLanguageProperties).toEqual({
      title: "Echo",
      description: "Returns its input",
      inputSchema: echo.inputSchema,
      outputSchema: { type: "string" },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
    });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.exposedTo).toBeUndefined();
  });

  test("an explicit output schema and exposedTo are passed through", async () => {
    const { live } = installDraftApi();
    await defineAgentTool({ ...echo, outputSchema: { type: "object" } }, { exposedTo: ["https://app.example.com"] });
    const { tool, options } = live.get("echo")!;
    expect(tool.naturalLanguageProperties.outputSchema).toEqual({ type: "object" });
    expect(options.exposedTo).toEqual(["https://app.example.com"]);
  });

  test("results come back as strings (JSON for objects) and receive an abort signal", async () => {
    const { live } = installDraftApi();
    let seen: AbortSignal | undefined;
    await defineAgentTool({
      ...echo,
      name: "ctx",
      execute: (_args: unknown, ctx?: { signal?: AbortSignal | undefined }) => {
        seen = ctx?.signal;
        return { ok: true };
      },
    });
    const out = await live.get("ctx")!.tool.execute({}, { signal: new AbortController().signal });
    expect(out).toBe('{"ok":true}');
    expect(seen).toBeInstanceOf(AbortSignal);
  });

  test("aborting the caller's signal unregisters the tool", async () => {
    const { live } = installDraftApi();
    const ac = new AbortController();
    await defineAgentTool(echo, { signal: ac.signal });
    expect(live.has("echo")).toBe(true);
    ac.abort();
    expect(live.has("echo")).toBe(false);
    expect(await unregisterAgentTool("echo")).toBe(false);
  });

  test("unregisterAgentTool removes a tool even though the draft has no unregister method", async () => {
    const { live } = installDraftApi();
    await defineAgentTool(echo);
    expect(await unregisterAgentTool("echo")).toBe(true);
    expect(live.has("echo")).toBe(false);
  });

  test("registering the same name again replaces the earlier tool instead of failing", async () => {
    const { live, calls } = installDraftApi();
    await defineAgentTool(echo);
    await defineAgentTool({ ...echo, description: "Second version" });
    expect(live.get("echo")!.tool.naturalLanguageProperties.description).toBe("Second version");
    expect(calls).toHaveLength(2);
  });

  test("getAgentTools lists and executeAgentTool runs through the listed tool object", async () => {
    installDraftApi();
    await defineAgentTool(echo);
    expect((await getAgentTools()).map((t) => t["name"])).toEqual(["echo"]);
    expect(await executeAgentTool("echo", { q: "hi" })).toBe('{"heard":"hi"}');
    expect(await executeAgentTool("missing", {})).toBeUndefined();
  });

  test("provideAgentContext registers a set; clearAgentContext and a new provide replace it", async () => {
    const { live } = installDraftApi();
    const tool = (name: string) => ({ ...echo, name });
    expect(await provideAgentContext([tool("a"), tool("b")])).toBe(true);
    expect([...live.keys()].sort()).toEqual(["a", "b"]);
    await provideAgentContext([tool("c")]);
    expect([...live.keys()]).toEqual(["c"]);
    expect(await clearAgentContext()).toBe(true);
    expect(live.size).toBe(0);
  });

  test("invalid names are rejected before reaching the browser", async () => {
    const { live } = installDraftApi();
    await expect(defineAgentTool({ ...echo, name: "bad name!" })).rejects.toThrow(/Invalid WebMCP tool name/);
    expect(live.size).toBe(0);
  });

  test("toolManager is preferred when a legacy modelContext is also present", async () => {
    const { live } = installDraftApi();
    let legacyCalled = false;
    (g["document"] as { modelContext: Record<string, unknown> }).modelContext["registerTool"] = () => {
      legacyCalled = true;
    };
    await defineAgentTool(echo);
    expect(live.has("echo")).toBe(true);
    expect(legacyCalled).toBe(false);
  });
});

describe("Chrome-documented API: modelContext.registerTool", () => {
  test("still registers on document.modelContext and unregisters on abort", async () => {
    const registered: any[] = [];
    const removed: string[] = [];
    g["document"] = {
      modelContext: {
        registerTool: (tool: any) => void registered.push(tool),
        unregisterTool: (name: string) => void removed.push(name),
      },
    };
    const ac = new AbortController();
    const res = await defineAgentTool(echo, { signal: ac.signal });
    expect(res.registered).toBe(true);
    expect(registered[0].description).toBe("Returns its input");
    expect(registered[0].naturalLanguageProperties).toBeUndefined();
    ac.abort();
    expect(removed).toEqual(["echo"]);
  });

  test("with no WebMCP API at all, registration reports false and the helpers do nothing", async () => {
    expect((await defineAgentTool(echo)).registered).toBe(false);
    expect(await getAgentTools()).toEqual([]);
    expect(await executeAgentTool("echo")).toBeUndefined();
    expect(await unregisterAgentTool("echo")).toBe(false);
    expect(await provideAgentContext([])).toBe(false);
    expect(await clearAgentContext()).toBe(false);
  });
});

/**
 * A fake of Chrome 159's `document.modelContext` (verified against the real browser): registerTool takes a signal, there
 * is no unregisterTool, getTools returns Tool objects with an origin and no `execute`, and executeTool needs the Tool
 * object, rejecting a name with the same TypeError Chrome throws.
 */
function installChromeApi() {
  const live = new Map<string, { tool: any; options: any; origin: string }>();
  const executeCalls: unknown[][] = [];
  const registered: Array<{ tool: any; options: any }> = [];
  g["document"] = {
    modelContext: {
      registerTool(tool: any, options: any = {}) {
        if (live.has(tool.name)) throw new Error("InvalidStateError: duplicate tool name");
        registered.push({ tool, options });
        live.set(tool.name, { tool, options, origin: options.__origin ?? "https://self.example" });
        options.signal?.addEventListener("abort", () => live.delete(tool.name), { once: true });
      },
      getTools(opts?: { fromOrigins?: string[] }) {
        return [...live.values()]
          .filter((e) => e.origin === "https://self.example" || opts?.fromOrigins?.includes(e.origin))
          .map((e) => ({ name: e.tool.name, origin: e.origin, description: e.tool.description, __entry: e }));
      },
      async executeTool(tool: any, input: unknown, options?: unknown) {
        executeCalls.push([tool, input, options]);
        if (typeof tool === "string") {
          throw new TypeError("Failed to execute 'executeTool' on 'ModelContext': parameter 1 is not of type 'Tool'.");
        }
        return tool.__entry.tool.execute(input);
      },
    },
  };
  return { live, executeCalls, registered };
}

describe("Chrome 159 modelContext (no toolManager, no unregisterTool)", () => {
  test("registration always hands Chrome a signal and forwards exposedTo", async () => {
    const { registered } = installChromeApi();
    expect((await defineAgentTool(echo, { exposedTo: ["https://b.example"] })).registered).toBe(true);
    expect(registered[0]?.options.signal).toBeInstanceOf(AbortSignal);
    expect(registered[0]?.options.exposedTo).toEqual(["https://b.example"]);
  });

  test("executeAgentTool retries with the listed Tool object when Chrome rejects a name", async () => {
    const { executeCalls } = installChromeApi();
    await defineAgentTool(echo);
    expect(await executeAgentTool("echo", { q: "hi" })).toEqual('{"heard":"hi"}');
    expect(typeof executeCalls[0]?.[0]).toBe("string");
    expect((executeCalls[1]?.[0] as { name: string }).name).toBe("echo");
  });

  test("a TypeError thrown by the tool itself is rethrown and the tool runs once", async () => {
    const { executeCalls } = installChromeApi();
    const doc = g["document"] as { modelContext: { executeTool: (...a: unknown[]) => Promise<unknown> } };
    doc.modelContext.executeTool = async (...a: unknown[]) => {
      executeCalls.push(a);
      throw new TypeError("x.map is not a function");
    };
    await expect(executeAgentTool("echo", {})).rejects.toThrow("x.map is not a function");
    expect(executeCalls).toHaveLength(1);
  });

  test("unregisterAgentTool and an aborted signal remove tools although Chrome has no unregisterTool", async () => {
    const { live } = installChromeApi();
    await defineAgentTool(echo);
    expect(await unregisterAgentTool("echo")).toBe(true);
    expect(live.has("echo")).toBe(false);
    const ac = new AbortController();
    await defineAgentTool({ ...echo, name: "temp" }, { signal: ac.signal });
    expect(live.has("temp")).toBe(true);
    ac.abort();
    expect(live.has("temp")).toBe(false);
    expect(await unregisterAgentTool("temp")).toBe(false);
  });

  test("registering a name again replaces the earlier tool", async () => {
    const { live, registered } = installChromeApi();
    await defineAgentTool(echo);
    await defineAgentTool({ ...echo, description: "second" });
    expect(live.get("echo")?.tool.description).toBe("second");
    expect(registered).toHaveLength(2);
  });

  test("a tool another origin exposed is found only with fromOrigins, which is not passed to executeTool", async () => {
    const { live, executeCalls } = installChromeApi();
    live.set("remote", {
      tool: { name: "remote", description: "r", execute: () => "from b" },
      options: {},
      origin: "https://b.example",
    });
    expect(await getAgentTools()).toEqual([expect.objectContaining({ name: "echo" })].slice(0, 0));
    expect(await executeAgentTool("remote")).toBeUndefined();
    expect(await executeAgentTool("remote", {}, { fromOrigins: ["https://b.example"] })).toBe("from b");
    expect(executeCalls.at(-1)?.[2]).toBeUndefined();
    expect((await getAgentTools({ fromOrigins: ["https://b.example"] })).map((t) => t["name"])).toEqual(["remote"]);
  });
});
