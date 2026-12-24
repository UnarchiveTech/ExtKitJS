# Control Bridge & Live Commands

`extkit dev` starts a small control bridge: a loopback HTTP + WebSocket server that lets other processes inspect and drive the running extension - reload it, navigate, evaluate JavaScript, read logs, or send actions to a runtime that connects to it.

The bridge exists only while `extkit dev` runs. It is started after the first build, bound to `127.0.0.1`, and removed on shutdown.

## Session discovery

There is no fixed port. On start the bridge binds an ephemeral port and writes a session file:

```text
{rootDir}/.extkit/control-session.json
```

| Field | Meaning |
| :--- | :--- |
| `pid` | PID of the `extkit dev` process |
| `port` | Bridge port (ephemeral) |
| `httpUrl` | `http://127.0.0.1:<port>/control` - command endpoint |
| `wsUrl` | `ws://127.0.0.1:<port>/ws` - producer/consumer socket (no token in the URL) |
| `token` | Bearer token for both endpoints |
| `rootDir` | Project root the session belongs to |
| `browser`, `outDir` | Target browser and active output directory, when known |
| `debugUrl` | Chromium only: the dev browser's DevTools address, `http://127.0.0.1:<port>`, once it is up. Only with `extkit dev --open`. See [Browser MCP Servers](/guide/essentials/browser-mcp-servers#attach-to-the-extkit-dev-browser) |
| `startedAt` | ISO timestamp |

Every `extkit` control command reads this file from the project root, so two projects running `extkit dev` at once never see each other's sessions. If the file is missing you get:

```text
No active control session found at <rootDir>/.extkit/control-session.json. Run `extkit dev` first.
```

The file is deleted when the dev server stops cleanly. A crashed dev process can leave a stale file behind - the request then fails to connect; delete the file or restart `extkit dev`.

## Security model

What the bridge enforces:

- **Loopback only.** It binds `127.0.0.1`; there is no option to expose it on another interface.
- **Bearer token on every command.** `POST /control` requires `Authorization: Bearer <token>` and returns `401` otherwise.
- **Token on the socket.** The first frame must be `{ "type": "auth", "token": "<token>" }`. The bridge replies `{ "type": "auth:ok" }`; any other first frame, a wrong token, or no frame within 5 seconds closes the socket (code `1008`). The token is never accepted in the URL, so it cannot leak into logs.
- **Random per-session token.** Generated with `crypto.randomUUID()` (dashes stripped) each time `extkit dev` starts.

What it does not do:

- It does not validate the `Origin` header, so treat the token - and the session file - as the only access control.
- It does not set an explicit file mode on `.extkit/control-session.json`; it inherits your umask. Keep `.extkit/` out of version control (as the project-structure guide already recommends).
- `eval` has no separate allow-flag: anyone who can read the session file can evaluate code in the browsing context.

## Commands

All seven CLI verbs send one action and print the bridge's JSON response. `--json` (or `--format json`) pretty-prints it; `logs --format ndjson` prints one JSON object per line. A non-`ok` response exits non-zero.

| CLI | Action / payload | What `extkit dev` does |
| :--- | :--- | :--- |
| `extkit reload` | `reload`, `{}` | Sends `extension-reload` on the dev reload socket and broadcasts the command to bridge clients. Returns `{ reloaded: true }`. |
| `extkit navigate <url>` | `navigate`, `{ url }` | With a browser attached, navigates the first ordinary tab: through the Chrome DevTools Protocol (`Page.navigate`) in Chrome, Edge and Opera, and through WebDriver BiDi in Firefox. Without one, broadcasts `{ dispatched: true, url }`. |
| `extkit open <url>` | `open`, `{ url }` | Same handler as `navigate` - it navigates the first context rather than opening a new tab. |
| `extkit eval <expression>` | `eval`, `{ expression }` | Runs the expression in the first ordinary tab (`Runtime.evaluate` in Chrome, Edge and Opera, `script.evaluate` in Firefox) with `awaitPromise: true`. In Chrome the reply is `{ result: <value> }`; a script that throws makes the command fail with the error text. Without a browser it broadcasts instead. |
| `extkit act` | `act`, `{}` | Handled by the runtime client injected into the background: opens the extension action popup, or dispatches an `extkit:act` event when that API is unavailable. Returns the client's result. |
| `extkit logs` | `logs`, `{ level?, limit? }` | Returns `{ entries }` from the ring buffer (see below). |
| `extkit storage <get\|set\|remove> [key] [value]` | `storage`, `{ op, key, value }` | Handled by the runtime client injected into the background against `browser.storage`; `get` returns the stored value. Values are stored as strings. |

Three actions have no CLI verb and are reachable only over HTTP or through the API: `status` and `ping` (both return the session plus `connectedClients` and `logCount`), and `logs:clear`.

### Runtime client (`act` & `storage`)

`reload`, `navigate`, `open`, `eval`, `logs` and `logs:clear` are resolved by the dev server. `act` and `storage` are answered by a small control client that the build appends to the background bundle while `extkit dev` runs - the same mechanism as the reloader. It connects to `wsUrl`, reconnects when the service worker restarts, and implements both actions:

- `storage` reads and writes `browser.storage` using the same `area:key` convention as the `storage` helper (`local:`, `sync:`, `session:`, `managed:`; a bare key uses `local`).
- `act` opens the extension action popup through `action.openPopup()` (`browserAction.openPopup()` on MV2). If the API is missing or rejects, it dispatches an `extkit:act` `CustomEvent` on the worker's global scope and reports `{ acted: false, dispatched: true }`.

The client replies with `{ type: "rpc:result", id, ok, result }`, so `extkit storage get sync:theme` prints the value. When no client is attached - for example a bridge started with `startControlBridge()` and no runtime - the same commands resolve to `{ dispatched: false, reason: "No active browser client connected" }`.

### Calling the bridge from code

```ts
import { readControlSession, sendControlCommand } from "extkitjs";

const session = await readControlSession(process.cwd());
console.log(session?.httpUrl, session?.browser);

const logs = await sendControlCommand(process.cwd(), "logs", { level: "error", limit: 20 });
```

`sendControlCommand(rootDir, action, payload?)` throws if no session file exists and otherwise returns `{ ok, action, result?, error? }`. For non-JavaScript callers, read `httpUrl` and `token` from the session file and `POST` `{ action, payload }` with the bearer header.

### Connecting a runtime

The injected client is enough for `act` and `storage`. To answer commands from your own code - a content script, a test, or a bridge you started yourself - connect the exported client:

```ts
import { connectControlBridge, readControlSession } from "extkitjs";

const session = await readControlSession(process.cwd());
const client = connectControlBridge({ url: session!.wsUrl, token: session!.token });

client.log({ level: "info", context: "background", text: "worker booted" });
// client.close() stops reconnecting.
```

`handlers` overrides or adds command handlers; the defaults are the `act` and `storage` implementations described above.

## Log ring buffer

Logs live in memory for the lifetime of the dev session: `LogRingBuffer` keeps the most recent **500** entries by default (`maxLogs` when starting the bridge yourself) and drops the oldest first.

Each entry:

| Field | Type |
| :--- | :--- |
| `id` | Incrementing integer, starting at 1 |
| `ts` | ISO timestamp (assigned on push when not supplied) |
| `level` | `"log" \| "info" \| "warn" \| "error" \| "debug"` |
| `context` | Free-form source label, e.g. `"background"` |
| `url`, `tabId` | Optional page context |
| `text` | The message |

`logs` accepts `level` (exact match), `context` (exact match), `url` (substring match) and `limit` (last N after filtering). The CLI exposes only `--level` and `--limit`; the other filters are available through `sendControlCommand` or the HTTP endpoint. `logs:clear` empties the buffer.

Entries arrive over the WebSocket - the buffer is fed by `{ type: "log", entry }` frames sent by whatever connects to `wsUrl`, plus anything you push through `ControlBridgeHandle.pushLog`. Nothing is captured from the browser console automatically, so `extkit logs` is empty until a producer connects.

## WebSocket protocol

Connect to `session.wsUrl` and send the `auth` frame first. Frames are JSON objects:

| Direction | Frame | Purpose |
| :--- | :--- | :--- |
| client → bridge | `{ type: "auth", token }` | First frame; required before anything else |
| bridge → client | `{ type: "auth:ok" }` | Authentication accepted |
| client → bridge | `{ type: "log", entry }` | Append to the ring buffer |
| client → bridge | `{ type: "rpc:result", id, ok, result?, error? }` | Answer a command that carried an `id` |
| bridge → client | `{ type: "command", action, payload, id? }` | Command; `id` is present when the bridge awaits a reply |

A command that no `onCommand` handler resolves (returning `undefined`) is sent to the first connected client with an `id`, and the HTTP request waits up to **5 seconds** for the matching `rpc:result`; a timeout or a rejected result surfaces as a `500` with an `error` message. With no connected client the response reports `{ dispatched: false }` instead of waiting.

A client disconnecting removes it from `connectedClients`. `reload`, `navigate`, `open`, `eval` and the log actions never depend on a client; `act` and `storage` report `{ dispatched: false }` with a reason when no runtime is attached.

## Programmatic use

```ts
import { startControlBridge } from "extkitjs";

const bridge = await startControlBridge({
  rootDir: process.cwd(),
  browser: "chrome",
  outDir: ".extension/chrome-mv3",
  maxLogs: 200,
  onCommand: async (action, payload) => {
    if (action === "status") return { ready: true };
    return { handled: action, payload };
  },
});

console.log(bridge.session.httpUrl);
bridge.pushLog({ level: "info", context: "background", text: "worker booted" });
bridge.broadcastCommand("reload");

await bridge.stop(); // closes the server and deletes the session file
```

The handle exposes `session`, `logs` (the `LogRingBuffer`), `pushLog`, `broadcastCommand` and `stop`.

## See also

- [Control a running dev session](/cli/session)
- [Dev Server & Live Reload](/guide/essentials/dev-and-testing)
- [extkit dev](/cli/dev)
