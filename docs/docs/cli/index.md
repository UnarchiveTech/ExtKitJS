---
description: "The extkit command line: every command, the flags they share, exit codes, and saved defaults."
---

# Command Line

The `extkit` command (also installed as `extkitjs`) builds, runs, checks and ships an extension. Run it with `bunx extkitjs <command>`, or `extkit <command>` once it is installed.

Every command takes an optional project folder: `extkit build ./my-extension`. Without one it uses the current folder.

## The commands you use most

| Command | What it does |
| :--- | :--- |
| [`extkit init`](/cli/init) | Create a project |
| [`extkit dev`](/cli/dev) | Build, watch and reload |
| [`extkit build`](/cli/build) | Production build for one or more browsers |
| [`extkit pack`](/cli/pack) | Make the `.zip` or `.xpi` you upload |
| [`extkit audit`](/cli/audit) | Check permissions and the manifest before a release |
| [`extkit doctor`](/cli/doctor) | Check the project and your machine, and fix what is safe to fix |
| `extkit publish` | Upload to a store. See [Publishing](/guide/essentials/publishing) |
| `extkit test` | Run your tests. See [Testing](/guide/essentials/testing) |

More commands:

| Command | What it does |
| :--- | :--- |
| [`extkit migrate`](/cli/migrate) | Move over a WXT, Plasmo, Extension.js or CRXJS project |
| [`extkit start`, `extkit preview`](/cli/preview) | Try the production build |
| [`prepare`, `env`, `clean`, `listing`](/cli/project-commands) | Work on the project folder |
| [`extkit install-browser`](/cli/install) | Download a browser into extkit's cache |
| [`extkit install-device`](/cli/install#install-a-build-on-a-device) | Install a build on a connected device |
| [`extkit bundle`](/cli/bundle) | Make a submission folder with build instructions for a reviewer |
| [`extkit safari`](/cli/safari) | Make the Xcode project for Safari |
| [`devices`, `compat`, `mcp`, `telemetry`, `check-wxt`](/cli/tools) | Devices, support matrix, WebMCP tools, local log, migration readiness |
| [`reload`, `logs`, `eval` and others](/cli/session) | Control a running `extkit dev` |
| [`inspect`, `parity`, `smoke`, `verify-determinism`, `capabilities`](/cli/verify) | Inspect and verify a build |

The full list, with every flag, is in the [API Reference](/api/#cli-commands). `extkit help` prints it in the terminal.

## Flags every command shares

| Flag | Meaning |
| :--- | :--- |
| `--browser, -b <name>` | `chrome`, `firefox`, `firefox-android`, `safari`, `edge` or `opera`. The default comes from `extkit.config.ts`, then `chrome` |
| `--mv <2\|3>` | Manifest version |
| `--json` | Machine-readable output, for commands that have a report |

A report command (`audit`, `doctor`, `check-wxt`, `parity`, `init`, and others) prints formatted text in a terminal and **JSON when its output is not a terminal**, for example when piped or run in CI. `--json` forces JSON in a terminal. Set `NO_COLOR` to remove colour.

## Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | Done |
| `1` | The command ran and found a problem: a failed audit or doctor check, a blocked pack, a failed upload |
| `2` | The command was used wrongly: an unknown flag, a missing argument, an invalid target |

CI should rely on these. For example, `extkit audit` fails the job when it finds an error.

## Saving your defaults

`--save` on `dev` or `build` writes the browser, manifest version and the other build flags you passed into `.extkitrc.json` in the project folder, so you do not repeat them.

## See also

- [Installation](/guide/installation)
- [Configuration & Hooks](/guide/essentials/configuration)
