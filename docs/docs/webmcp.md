# W3C WebMCP (`navigator.modelContext`)

`extkit` has first-class support for the **W3C WebMCP** (`navigator.modelContext`) API, letting your extension expose structured tools and context to browser AI agents.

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

## Providing & Clearing Context

Use `provideAgentContext()` to attach dynamic page context and `clearAgentContext()` or `unregisterAgentTool()` when cleaning up.

## Inspecting Tools via CLI

List and validate all `defineAgentTool()` registrations across your `entrypoints/` using `extkit mcp`:

```bash
bunx extkitjs mcp
```

Or programmatically via `inspectAgentTools(srcDir)` from `"extkitjs"`.
