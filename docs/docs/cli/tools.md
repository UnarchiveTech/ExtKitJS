# devices, compat, mcp, telemetry and check

Five small commands that report on your machine, extkit itself or a project.

## `extkit devices`

```bash
extkit devices [--platform android|ios|harmonyos|all]
```

Lists the devices you can install a build on, and whether the tools to reach them are installed.

```json
{ "tools": { "adb": false, "hdc": false, "xcrun": true }, "devices": [] }
```

`adb` is Android's, `hdc` is HarmonyOS's, and `xcrun` is Xcode's for iOS. `--platform` limits the search; any other value exits with `2`. Install a build on a listed device with [`extkit install-device`](/cli/install).

## `extkit compat`

```bash
extkit compat [target] [--tier <n>]
```

Prints the support matrix for the browser adapters, as JSON: each one's engine, platforms, manifest versions, package formats, and a status for `build`, `runtime`, `devAndDebug`, `deviceInstall`, `packaging`, `signing` and `publishing`. Give a target (`chrome`) to see one adapter, or `--tier 1` for only that tier. A target that does not exist prints an empty list, not an error.

| Tier | Adapters |
| :--- | :--- |
| 1 | `chrome`, `edge`, `firefox` |
| 2 | `firefox-android`, `safari`, `opera`, `huawei-desktop` |
| 3 | `samsung-android`, `huawei-mobile`, `ladybird` (experimental) |
| 4 | `uc-harmonyos`, `qq-harmonyos` |

Each adapter can carry an `evidence` entry that says how well its support is known, with the date it was checked and the pages it rests on:

| Evidence | Meaning |
| :--- | :--- |
| `tested` | ExtKit's own real-browser tests cover it (Chrome and Firefox, in CI) |
| `documented` | The vendor's own page describes it (Samsung Internet; Huawei Browser on Windows and HarmonyOS PC; Ladybird, from its release notes and source) |
| `reported` | Only indirect or third-party evidence (no adapter is at this level now) |
| `unverified` | Nothing found, or not looked at (Huawei mobile, UC and QQ) |

An adapter with no `evidence` entry has not been assessed. Treat `partial` and `supported` on anything below `tested` as what we expect, not what we have seen. An adapter whose level differs by platform lists each one. Huawei Browser is `documented` on both Windows and HarmonyOS PC (Huawei's support pages describe Developer mode, `.crx` drag-in and loading an unpacked folder); Huawei publishes no way for a third party to list an extension in its store. Samsung's extensions program is a closed beta, so it is listed as gated.

The same data is on the [Compatibility Matrix](/guide/compatibility-matrix) page.

## `extkit mcp`

```bash
extkit mcp [dir] [--serve]
```

Lists the [WebMCP](/webmcp) tools your project registers with `defineAgentTool()`, as JSON with a `count`. A project that has none prints `{ "count": 0, "tools": [] }`. With `--serve` it runs an MCP server over stdio instead, so an agent can use the tools.

## `extkit telemetry`

```bash
extkit telemetry [status|enable|disable|clear] [dir]
```

Shows or changes whether extkit may keep a local log of events. **It is off by default, and extkit sends nothing over the network.** The log is a file, `.extkit/telemetry.json` in the project, that keeps the last 200 events. Nothing in the CLI records an event today, so the count stays at `0` unless your own tooling calls `recordTelemetryEvent`.

| Subcommand | What it does |
| :--- | :--- |
| `status` (default) | Prints whether it is enabled and how many events are stored. `--json` adds the path and the last ten events |
| `enable`, `disable` | Turns the log on or off |
| `clear` | Deletes the log file, which also turns it back off |

Set `EXTKIT_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` to force it off whatever the file says.

## `extkit check-wxt`

```bash
extkit check-wxt [dir]
```

Reports whether a **WXT** project is ready to migrate: the entrypoints it found, `blockers` that stop a migration, `warnings`, and a `reviewChecklist` of things to look at by hand. It exits with `1` when `ready` is `false`, so use it as a first step before [`extkit migrate`](/cli/migrate). On a project that is not WXT it reports `"isWxtProject": false` and `"ready": true`.
