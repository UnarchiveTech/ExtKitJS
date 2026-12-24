# AI Access

ExtKitJS is built to be used by coding agents (Claude Code, Cursor, Codex, Copilot and others) as well as by people. This page lists what is available and how to turn it on.

## Give the agent the docs

| What | Where | Use it for |
| --- | --- | --- |
| `llms.txt` | `https://docs.extkitjs.dev/llms.txt` | A map of every docs page, to paste into a chat or let an agent fetch. |
| Context7 | `context7.json` at the repo root | Agents that use [Context7](https://context7.com) can pull the current docs for `extkitjs`; it carries a few rules (package name, no hand-written manifest, no `eval`). |
| Agent skill | `skills/extkitjs/SKILL.md`, also inside the npm package at `node_modules/extkitjs/skills/extkitjs/SKILL.md` | A short briefing: commands, project layout, how to write entrypoints, a build-audit loop and the rules. |

### Install the skill

The skill is a single `SKILL.md` file. Copy it where your agent looks for skills:

```bash
mkdir -p .claude/skills/extkitjs
cp node_modules/extkitjs/skills/extkitjs/SKILL.md .claude/skills/extkitjs/SKILL.md
```

Use `~/.claude/skills/extkitjs/` instead to have it in every project. Other agents that read a skill folder or an `AGENTS.md` can use the same file: paste its content, or point to it.

## Let the agent drive the toolchain

Two ways, from simplest:

1. **The CLI.** `extkit build`, `extkit audit --json`, `extkit doctor --json` and the live commands below are plain commands an agent can run in a shell. Failures exit non-zero with a reason.
2. **The MCP server.** `extkit mcp --serve` gives MCP clients tools to build, audit and control a running dev session without a shell. See [MCP Server](/guide/essentials/mcp-server).

### Watch the running extension

With `extkit dev` running, an agent in another shell can see and control the extension through the [control bridge](/guide/essentials/control-bridge):

```bash
extkit logs --level error      # console output of the dev session
extkit eval "document.title"   # run JavaScript in the active tab
extkit reload                  # rebuild and reload
extkit navigate https://example.com
```

Each command takes `--json`. The bridge listens on `127.0.0.1` only and needs the token in `.extkit/control-session.json`. Read [what that exposes](/guide/essentials/control-bridge) before you give an agent shell access to a machine where you are signed in to sites in the dev browser.

## Let AI agents use your extension

The other direction: your extension can offer tools to the browser's AI agent with [WebMCP](/webmcp) (`defineAgentTool`). `extkit mcp` (without `--serve`) lists the tools your project registers.

## Keep it safe

- Review what an agent changes in `manifest` and `permissions`. A new permission shows a warning to your users.
- Do not give an agent your store credentials. `extkit publish` reads them from environment variables; leave them out of the agent's environment unless you want it to publish.
- `.extkit/` holds the dev session token. Keep it out of version control and out of what you paste into a chat.

## See also

- [MCP Server](/guide/essentials/mcp-server)
- [Browser MCP Servers](/guide/essentials/browser-mcp-servers)
- [W3C WebMCP](/webmcp)
- [devices, compat, mcp, telemetry and check](/cli/tools)
