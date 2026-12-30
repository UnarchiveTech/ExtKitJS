# W3C WebMCP

`extkit` has first-class support for **WebMCP**, the W3C Web Machine Learning Community Group draft that lets a page or extension expose structured tools to browser AI agents. WebMCP is a Community Group draft, not a W3C standard, and it has changed shape, so `extkit` supports both versions of the API (see [Browser support](#browser-support)).

## Registering an Agent Tool

```ts
import {
  defineAgentTool,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
} from "#imports";

await defineAgentTool({
  name: "get_page_summary",
  description: "Extracts the title, URL, and heading count of the active tab",
  inputSchema: {
    type: "object",
    properties: {},
  },
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
  },
  execute: () => ({
    title: document.title,
    url: location.href,
    headings: document.querySelectorAll("h1, h2, h3").length,
  }),
});
```

`defineAgentTool()` resolves to `{ registered }`. `registered` is `false` when the browser has no WebMCP API, so you can call it unconditionally and check the result.

### Options

```ts
const controller = new AbortController();

await defineAgentTool(tool, {
  signal: controller.signal,                // abort to unregister the tool
  exposedTo: ["https://app.example.com"],   // other origins that may discover and run it
});
```

By default a tool is available to the same origin only. `exposedTo` opts other origins in; the consuming side must also ask for them: `getAgentTools({ fromOrigins })` lists them, and `executeAgentTool(name, input, { fromOrigins })` runs one. Without `fromOrigins`, a tool another origin exposed is neither listed nor run, and a tool registered without `exposedTo` is never visible to other origins.

Another origin's tool only appears when the page is allowed to see it. For a tool in an iframe, the embedding page needs `allow="tools"` on the iframe (without it, Chrome 159 hid the tool).

### Annotations

| Hint | Meaning |
| :--- | :--- |
| `readOnlyHint` | The tool only reads. |
| `untrustedContentHint` | The result contains content from outside your control (page text, user data); an agent should not follow instructions inside it. |
| `consequentialHint` | Running the tool has effects such as sending or deleting something. |
| `debugging` | The tool is for debugging. |

`destructiveHint`, `idempotentHint` and `openWorldHint` from earlier versions of the API are still passed along for browsers that read them.

## Providing & Clearing Context

Use `provideAgentContext()` to register a set of tools, and `clearAgentContext()` or `unregisterAgentTool()` when cleaning up. Calling `provideAgentContext()` again replaces the previous set.

## Browser support

| API shape | Where | What `extkit` does |
| :--- | :--- | :--- |
| `window.toolManager.registerTool()` with a list-only `document.modelContext` (December 2026 draft) | Current spec. Tested in Chrome for Testing Canary 162 with `--enable-experimental-web-platform-features`. | Registers through `toolManager`. Tools are removed by aborting a signal, so `unregisterAgentTool()` does that for you. `executeAgentTool()` runs a tool through the object `getTools()` returns. |
| `document.modelContext.registerTool()`, `getTools()`, `executeTool()` | What Chrome's documentation shows today. Tested in Chrome 159 with `--enable-experimental-web-platform-features`. | Registered with `registerTool` and always given a signal, because Chrome 159 has no `unregisterTool`: `unregisterAgentTool()` aborts that signal. `executeTool()` takes the Tool object `getTools()` returned (not its name), so `executeAgentTool()` tries the name and then the object. |
| `navigator.modelContext` | Used by some earlier guides | Used only if `document.modelContext` is absent. |

As of December 2026, Chrome has WebMCP only as an origin trial (from Chrome 149) and behind `chrome://flags/#enable-webmcp-testing`, and its documentation uses `document.modelContext.registerTool()`. The draft spec puts registration on `window.toolManager`. `toolManager` is present in Chrome Canary 162 behind `--enable-experimental-web-platform-features` (not in Chrome 159), so no stable browser ships it yet and both paths stay supported. Firefox and Safari show no support signal, and Edge has not been checked.

We ran the helpers against a real Chrome 159 (`test/e2e/webmcp.e2e.test.ts`, opt-in with `EXTKIT_E2E=1`): register, list, execute, unregister, abort, and `exposedTo` between two origins (`localhost:4180` and `localhost:4181`) all behave as described above. The same test passes on Chrome 159 (`document.modelContext` only) and Canary 162 (`toolManager` as well).

If a browser has `toolManager`, it is used even when a `modelContext` registration API also exists. If none of them exist, nothing is registered and `registered` is `false`.

Tools are only available in secure contexts (HTTPS), and the draft gates them with a `tools` Permissions Policy that defaults to the page itself. The draft says nothing about browser extensions, so how an extension's tools reach an agent is up to the browser. Check the [draft](https://webmachinelearning.github.io/webmcp/) for changes.

## Inspecting & Testing Tools via CLI

List all `defineAgentTool()` registrations across your `entrypoints/` using `extkit mcp`:

```bash
bunx extkitjs mcp
```

Audit WebMCP tool definitions, validate their JSON Schemas, and test invocations with `extkit mcp-test`:

```bash
bunx extkitjs mcp-test --static
bunx extkitjs mcp-test --static --call get_page_summary --input '{}'
bunx extkitjs mcp-test --url https://example.com --call get_page_summary --input '{}'
```

- `--static` runs fast AST and schema checks with no browser required (ideal for CI).
- Without `--static`, `extkit mcp-test` launches Chrome, probes `document.modelContext` / `navigator.modelContext`, validates discovered tool schemas, and invokes `--call <tool>` when given.
- `extkit audit` also runs 8 static WebMCP security rules (`WEBMCP_INVALID_NAME`, `WEBMCP_DUPLICATE_NAME`, `WEBMCP_MISSING_DESCRIPTION`, `WEBMCP_MISSING_SCHEMA`, `WEBMCP_UNSTRICT_SCHEMA`, `WEBMCP_DESTRUCTIVE_NO_GUARD`, `WEBMCP_NETWORK_NO_HINT`, `WEBMCP_UNTRUSTED_OUTPUT_NO_HINT`).

Or programmatically via `inspectAgentTools(srcDir)` from `"extkitjs"`.

## See also

- [MCP Server](/guide/essentials/mcp-server)
- [AI Access](/guide/essentials/ai-access)
- [devices, compat, mcp, telemetry and check](/cli/tools)
