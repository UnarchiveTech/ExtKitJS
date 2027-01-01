# Browser MCP Servers

Chrome, Firefox and Safari each have an MCP server that lets an AI agent drive a real browser: open pages, read the console and network, take screenshots. They work next to ExtKit's own [MCP server](/guide/essentials/mcp-server). ExtKit builds the extension; the browser server loads it and shows what happened.

This page is what was tried with ExtKit, not a promise about every version. Checked on 23 December 2026 with Chrome DevTools MCP 1.17.0, Firefox MCP 0.11.2 (`@mozilla/firefox-devtools-mcp`) and the server in Safari 27.3 (the Safari tools were tried again on 1 January 2027).

| Browser | Server | Loads your extension | Reload after a rebuild |
| --- | --- | --- | --- |
| Chrome | [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp), from Google | Yes (`install_extension`) | Yes (`reload_extension`) |
| Firefox | [Firefox MCP](https://firefox-source-docs.mozilla.org/ai-agent-tools/firefox-devtools-mcp.html), from Mozilla | Yes (`install_extension`) | Install it again |
| Safari | The server built into Safari 27 (`safaridriver --mcp`) | No extension tools | No |

## How the pieces fit

1. The agent asks `extkit_build` (or you run `extkit build`) to write the extension to `dist/`.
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
| `install_extension` | Load an unpacked folder. Give the absolute path to `dist/chrome-mv3`. Returns the extension id. |
| `list_extensions` | Name, id, version and whether it is enabled. |
| `reload_extension` | Reload by id. Run it after `extkit build`. |
| `trigger_extension_action` | Click the toolbar action. |
| `uninstall_extension` | Remove it. |

A working loop: `extkit build`, then `install_extension` with `.../dist/chrome-mv3`. Change the code, run `extkit build` again, then `reload_extension` with the same id. `list_extensions` then shows the new version.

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
| `install_extension` | `type: "path"`, `path`: the absolute path to `dist/firefox-mv3`, `permanent: false` for a temporary install. |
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

All 17 were called in a real Safari 27.3 session on 1 January 2027 (macOS), against a small local page, and worked as described here. Most answer in under 2 seconds; `get_network_request` took about 5.

| Tool | Use |
| --- | --- |
| `list_tabs`, `create_tab`, `switch_tab`, `close_tab` | Tabs by handle (`page-<uuid>`; use the whole handle). `create_tab` and `switch_tab` make that tab the one that the other tools act on. `list_tabs` starts empty and shows every tab as `active: false`. |
| `navigate_to_url` | Opens the address (it makes the first tab by itself), waits for the load and returns the page content. |
| `wait_for_navigation`, `page_info` | `wait_for_navigation` waits for a load (30 s by default) and returns the final URL and title; it waits only for a load that has already started, so called before the load begins it returns at once. `page_info` gives the current URL and title. |
| `get_page_content` | Reads the page with WebKit's text extraction. The default `textTree` format lists what can be acted on with a number: `input uid=60 label=Name`, `button uid=61 'Load data'`. Also `markdown`, `text`, `json`, `html`, `plainText`; `region: "entire_page"` for more than the visible part. |
| `page_interactions` | A batch of `click`, `type` (`replaceAll`, `pressReturn`), `keyPress`, `scroll`, `selectText`, `selectMenuItem`, `hover`, `highlightText`. Each step targets a `node` (a UID), a `text` to find on the page, or a `point`. Answers with a diff of what changed. |
| `evaluate_javascript` | Runs a function body in the page; `return` the value. `$uid(60)` is the element with that UID. |
| `list_network_requests`, `get_network_request` | Requests with method, status, type, size and who started them; filter by method, status range and part of the URL. The detail call adds request and response headers and a text response body. |
| `browser_console_messages` | The console since the page loaded, until cleared (it clears by default). |
| `browser_dialogs` | `list` shows the open dialog's message, `respond` accepts it (`inputText` answers a `prompt`), `dismiss` cancels it. An open dialog blocks the page's scripts, so open one from a timer or a click, not in the script that you are running. |
| `screenshot` | Saves a PNG (`savePath`, `full_page`) and returns the path. Its `node` option does nothing yet. |
| `set_viewport_size`, `set_emulated_media` | Window size; `print` or `screen` media (empty clears it). |

Things to know:

- **The network log starts at your first `list_network_requests`, and it needs a tab.** Called with no tab open it fails with "No active browsing context". Requests made before that call are not in it. Open a tab, then call it once before you load or click anything whose requests you want to see (tried: a fetch made after the first call was listed; the same fetch with no call before it was not).
- **UIDs change.** They are numbered for each page load and each session (62 in one run, 60 in the next), so read them from `get_page_content` each time; a UID from an earlier read fails with "stale uid".
- **It cannot mock or change requests**, and it cannot tell which tab is in front.
- It needs **Allow remote automation and external agents** on. Started from a tool that runs in a sandbox, Safari did not answer the request for a session (the same server worked from a Terminal window); the cause was not pinned down, so start it from your own Terminal or an MCP client that runs in your desktop session.

## Keep it safe

- These servers can run JavaScript in the page and read it. Use a separate profile (`--isolated` for Chrome; for Firefox leave out `--profilePath` and `--autoProfile`, which keep one) and do not point them at a browser where you are signed in to sites you care about.
- An agent that can reach both ExtKit's tools and a browser can build code and run it. Read the [AI Access](/guide/essentials/ai-access) safety notes.
- Versions and flags change quickly. If a flag above is refused, run the server with `--help`.

## See also

- [MCP Server](/guide/essentials/mcp-server)
- [AI Access](/guide/essentials/ai-access)
- [Control Bridge & Live Commands](/guide/essentials/control-bridge)
