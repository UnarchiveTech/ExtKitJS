# Browser MCP Servers

Chrome, Firefox and Safari each have an MCP server that lets an AI agent drive a real browser: open pages, read the console and network, take screenshots. They work next to ExtKit's own [MCP server](/guide/essentials/mcp-server). ExtKit builds the extension; the browser server loads it and shows what happened.

This page is what was tried with ExtKit, not a promise about every version. Checked on 23 December 2026 with Chrome DevTools MCP 1.17.0, Firefox MCP 0.11.2 (`@mozilla/firefox-devtools-mcp`) and the server in Safari 27.3.

| Browser | Server | Loads your extension | Reload after a rebuild |
| --- | --- | --- | --- |
| Chrome | [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp), from Google | Yes (`install_extension`) | Yes (`reload_extension`) |
| Firefox | [Firefox MCP](https://firefox-source-docs.mozilla.org/ai-agent-tools/firefox-devtools-mcp.html), from Mozilla | Yes (`install_extension`) | Install it again |
| Safari | The server built into Safari 27 (`safaridriver --mcp`) | No extension tools | No |

## How the pieces fit

1. The agent asks `extkit_build` (or you run `extkit build`) to write the extension to `.extension/`.
2. The browser server loads that folder.
3. After each change, rebuild, then reload in the browser server.
4. The agent reads the page, the console and the network with the browser server's tools.

ExtKit's [control bridge](/guide/essentials/control-bridge) and `extkit dev` live reload control the browser that `extkit dev --open` started. By default a browser server starts its own browser. For Chrome you can instead [attach it to the `extkit dev` browser](#attach-to-the-extkit-dev-browser), so the agent sees the same page, console and extension that live reload updates.

## Chrome

Add the server with the extensions tools turned on. They are off by default.

```json
{
  "mcpServers": {
    "extkit": { "command": "extkit", "args": ["mcp", "--serve"] },
    "chrome-devtools": {
      "command": "npx",
      "args": [
        "-y",
        "chrome-devtools-mcp@latest",
        "--categoryExtensions",
        "--filesystemRoot",
        "/absolute/path/to/my-extension"
      ]
    }
  }
}
```

`--filesystemRoot` lets the server read your project folder; without it only the system temp folder is allowed. Add `--headless --isolated` to run without a window and with a throwaway profile.

The tools for extensions:

| Tool | Use |
| --- | --- |
| `install_extension` | Load an unpacked folder. Give the absolute path to `.extension/chrome-mv3`. Returns the extension id. |
| `list_extensions` | Name, id, version and whether it is enabled. |
| `reload_extension` | Reload by id. Run it after `extkit build`. |
| `trigger_extension_action` | Click the toolbar action. |
| `uninstall_extension` | Remove it. |

A working loop: `extkit build`, then `install_extension` with `.../.extension/chrome-mv3`. Change the code, run `extkit build` again, then `reload_extension` with the same id. `list_extensions` then shows the new version.

### Attach to the extkit dev browser

`extkit dev --open` prints the browser's DevTools address and also writes it to `.extkit/control-session.json` as `debugUrl`:

```text
[extkit dev] DevTools endpoint: http://127.0.0.1:51978 (a browser MCP server can attach with --browserUrl)
```

Give that address to the server instead of letting it start a browser. The port changes on every run, so read it from the line above or the file:

```bash
npx chrome-devtools-mcp@latest --browserUrl http://127.0.0.1:51978 --categoryExtensions --filesystemRoot "$PWD"
```

Tried with Chrome DevTools MCP 1.17.0 and Chrome for Testing 159: `list_pages`, `list_extensions` (showing the extkit build), `evaluate_script` in a page and `reload_extension` all worked on the `extkit dev` browser. Notes:

- The browser belongs to `extkit dev`. Stop the dev server and the address stops working. Do not call `install_extension` on it: `extkit dev` already loaded the build.
- This is Chromium only. Firefox has no such address; its debugging port speaks a different protocol (WebDriver BiDi) and one session at a time.
- The address is not protected by a token. Any program of your user can use it while `extkit dev` runs, and an agent attached to it can do what you can do in that browser. The dev profile is a throwaway one with no sign-ins; keep it that way.
- An MV3 service worker that is asleep may not be listed until it wakes.

## Firefox

```json
{
  "mcpServers": {
    "firefox": {
      "command": "npx",
      "args": [
        "-y",
        "@mozilla/firefox-devtools-mcp@latest",
        "--tools", "pages", "console", "webextension", "management", "launch"
      ]
    }
  }
}
```

`--tools` picks which groups of tools to offer; `webextension` is the one with install and uninstall. Add `--firefoxPath <path>` to use a particular Firefox (`extkit install-browser firefox` downloads one) and `--headless` for no window.

| Tool | Use |
| --- | --- |
| `install_extension` | `type: "path"`, `path`: the absolute path to `.extension/firefox-mv3`, `permanent: false` for a temporary install. |
| `list_extensions` | Name, version, id, manifest version and whether it is active. |
| `uninstall_extension` | Remove by id. |

There is no reload tool. After `extkit build -b firefox`, call `install_extension` with the same path again. ExtKit's Firefox builds carry a fixed add-on id, so the new install replaces the old one in place and `list_extensions` shows the new version.

Firefox allows one WebDriver BiDi session at a time. This server and `extkit dev` each want to own the browser, so do not point both at the same Firefox.

## Safari

Safari 27 and later has a server built in. Turn it on under **Safari → Settings → Developer → Allow remote automation and external agents**, then:

```json
{
  "mcpServers": {
    "safari": { "command": "/usr/bin/safaridriver", "args": ["--mcp"] }
  }
}
```

It offers 17 tools for tabs, page content, the console, the network, screenshots and running JavaScript. None of them loads or inspects a Safari web extension. A Safari extension still goes through the Xcode converter first; see [Safari](/guide/essentials/safari). Use this server to test the pages your extension talks to.

## Keep it safe

- These servers can run JavaScript in the page and read it. Use a separate profile (`--isolated` for Chrome; for Firefox leave out `--profilePath` and `--autoProfile`, which keep one) and do not point them at a browser where you are signed in to sites you care about.
- An agent that can reach both ExtKit's tools and a browser can build code and run it. Read the [AI Access](/guide/essentials/ai-access) safety notes.
- Versions and flags change quickly. If a flag above is refused, run the server with `--help`.

## See also

- [MCP Server](/guide/essentials/mcp-server)
- [AI Access](/guide/essentials/ai-access)
- [Control Bridge & Live Commands](/guide/essentials/control-bridge)
