# Control a running dev session

```bash
extkit reload [-b <browser>[,<browser>] | --all]
extkit navigate <url>
extkit open <url>
extkit eval <expression>
extkit act
extkit logs [--level <level>] [--limit <n>]
extkit storage [get|set|remove] [key] [value]
```

These commands talk to the browser that `extkit dev --open` started. They are for scripts and AI agents that need to drive the extension without clicking.

They find the session through `.extkit/control-session.json` in the project folder. **Start `extkit dev` first.** Without a session they print `No active control session found ... Run extkit dev first.` and exit with `1`.

## More than one browser

`extkit dev -b chrome,firefox` (or `--all`) runs one session per browser. Each writes `.extkit/control-session-<browser>.json`; `.extkit/control-session.json` is the one started last.

| You type | It goes to |
| :--- | :--- |
| `extkit reload` | The browser started last |
| `extkit reload -b firefox` | Firefox only |
| `extkit reload -b chrome,firefox` | Both, with one answer per browser |
| `extkit reload --all` | Every browser with a running session |

With several browsers the output is `{"ok": ..., "result": {"browsers": {"chrome": {...}, "firefox": {...}}}}`, and the exit code is `1` if any of them failed. A browser with no running session is an error that lists the ones that are running. The MCP tools `extkit_reload`, `extkit_logs`, `extkit_navigate` and `extkit_eval` take the same choice as a `browser` argument (a name, or `"all"`).

| Command | What it does |
| :--- | :--- |
| `reload` | Rebuilds and reloads the running extension |
| `navigate <url>`, `open <url>` | Sends the first tab to the URL. `open` does the same as `navigate`; it does not open a new tab |
| `eval <expression>` | Runs a JavaScript expression in that tab and prints the result |
| `act` | Opens the extension's action popup |
| `logs` | Prints the console messages the session collected. `--level` filters by level, `--limit` caps the count |
| `storage` | Reads or writes the extension's storage. The operation defaults to `get` |

To target a project other than the current folder, put its folder last: `extkit navigate https://example.com ./my-extension`. For `eval` and `storage` the last word counts as the folder only when it is a folder that exists.

All of them take `--json` for output a script can parse.

The channel is a local server that accepts only a token that extkit generates for the session. What it is, what it accepts and how to talk to it directly are in [Control Bridge](/guide/essentials/control-bridge).
