# Threat model

This covers what ExtKitJS protects, who it assumes can attack it, and what it does about each risk. It also lists what it does **not** protect against. Update it when the security surface changes (`AGENTS.md` requires this). Report a flaw through [SECURITY.md](../SECURITY.md).

## Scope and assumptions

ExtKitJS is a developer tool. It runs on a developer's machine and in CI, builds browser extensions, and ships them. Four things follow:

- **The project being built is trusted code.** `extkit.config.ts`, modules, plugins and the extension's own source run with the developer's privileges, the same as any `bun run` script. ExtKitJS does not sandbox them. Do not build or migrate a project you would not run.
- **The developer's machine and OS user are trusted.** Another process under the same OS user can read anything the developer can.
- **The network is not trusted.** Everything fetched is checked or served over HTTPS where the source allows it.
- **The only runtime dependency is `oxc-parser`.** Keeping that list short is a security control (see [Supply chain](#supply-chain)).

## Assets

| Asset | Why it matters |
| --- | --- |
| The dev browser profile | The control bridge can `eval`, `navigate`, `open`, `act` and read `storage` in it |
| Files on disk | Reachable through the MCP server and the build |
| Store credentials | Used by `extkit publish`; they can upload a malicious update to every user of the extension |
| The extension signing key (`key.pem`) | Controls the extension's identity |
| The published npm package | Every user's build runs it |
| End users of built extensions | They get whatever the build produced |

## Attackers considered

| Attacker | Can do |
| --- | --- |
| A web page open in the developer's browser | Send requests to `localhost` and to the dev server |
| Another machine on the network | Reach any port bound beyond loopback |
| A malicious or compromised dependency or project | Run code during install, config load or build |
| A malicious archive or download | Unpack outside the target folder or swap a binary |
| Someone who gets a built `.zip` or `dist/` | Read what is inside it |
| An attacker on the CI or release path | Alter what is published |

## Control bridge (`src/dev/control-bridge.ts`)

**Trust boundary:** anything that can read `.extkit/control-session.json` (mode `0600`, same OS user) is fully trusted. The bridge is equivalent to remote code execution in the dev browser for that user, by design.

| Threat | Mitigation |
| --- | --- |
| Other machines on the network | Binds `127.0.0.1` only |
| Malicious web page calling `localhost` | Bearer token required; web `Origin`s other than loopback and extension pages are rejected |
| DNS rebinding | `Host` header must be a loopback name on the bridge port |
| Token guessing and timing | 128-bit random token, constant-time comparison, unauthenticated sockets closed after 5 s |
| Token left on disk | Session file `0600`, deleted on `stop()` |

**Firefox system access.** Every Firefox that extkit starts (`dev`, `smoke`, `loop`, `test`) gets `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`. Firefox refuses to open a `moz-extension://` page for a remote client, and does not say what an add-on's address is, without it. It lets a client of the debugging port reach Firefox's own (privileged) APIs, not only web pages. That port listens on `127.0.0.1` only and Firefox's own Host and Origin checks apply, so the exposure is the same as for the Chromium debugging port: a process of the same OS user. Do not point `extkit` at a Firefox you use for browsing: extkit always uses its own throwaway profile.

**Residual risks**
- The WebSocket token is sent as the first frame, never in the URL. It is still embedded in the dev build of the background script (`dist/`), so do not share or commit dev builds.
- Other processes running as the same OS user can read the session file. Do not run `extkit dev` on shared, multi-user accounts.
- Do not commit `.extkit/` (it is gitignored by default).

## Dev server (`src/dev/index.ts`)

| Threat | Mitigation |
| --- | --- |
| A web page reading dev state or triggering reloads | State endpoints accept only loopback and extension origins (`isAllowedDevOrigin`); other origins get `403` |
| Path traversal when serving built files | Requested paths are resolved and must stay inside the output folder; tested in `test/dev-server.test.ts` |
| DNS rebinding (a web page whose name points at `127.0.0.1`) | While bound to a loopback address, every request needs a loopback `Host` header (`isLoopbackHostHeader`); others get `403` |
| Exposure beyond the machine | Binds `127.0.0.1` unless `dev.server.host` is changed on purpose; HTTPS is available with your own certificate |

**Residual risk:** if you set `dev.server.host` to a non-loopback address, anyone on that network can read your unbuilt output and trigger reloads. Do not do this on an untrusted network.

## MCP server (`src/mcp/server.ts`)

- `rootDir` arguments are resolved with `realpath` and must stay inside trusted roots, which blocks `..` and symlink escapes.
- The build tools only build, audit and list entrypoints. They do not run arbitrary commands.
- `extkit dev --open` on Chromium records the browser's DevTools address (`debugUrl`, loopback) in the session file and prints it, so a browser MCP server can attach with `--browserUrl`. The port was already open to any local process of the same user; the file only makes it easier to find. The address carries no token, and an attached agent can do anything in the dev profile, which is why the profile must stay a throwaway one.
- `extkit_reload` and `extkit_logs` talk to a running `extkit dev` through the control bridge (token from `.extkit/control-session.json`, same trusted-root check on `rootDir`). Reload rebuilds the project; logs return the dev session's console output, which may contain what the extension prints.
- The session file is read from the project, so a hostile project could name any address in it. `readControlSession` ignores a file whose `httpUrl` or `wsUrl` is not `127.0.0.1`, `localhost` or `[::1]`, so no command is sent elsewhere.
- Console output and `extkit_eval` results are text from pages and from the extension. An AI client may read instructions in them; treat them as data, not as commands.
- `extkit_navigate` and `extkit_eval` are not offered, and are refused if called, unless the server is started with `EXTKIT_MCP_ALLOW_CONTROL=1`. `extkit_eval` runs JavaScript in the dev browser's active tab, so an AI client with it can read any site that profile is signed in to. Use a profile with no sign-ins.
- Building runs the project's own config, so only point the server at projects you trust. An AI client that can name a project folder can make the server execute that folder's config.

## Running project code

Several commands execute code from the project they are pointed at:

| Command | What runs |
| --- | --- |
| Every command that loads the project config: `build`, `dev`, `pack`, `audit`, `doctor`, `inspect`, `test`, `smoke`, `listing`, `clean`, `prepare`, `publish`, and the MCP tools `extkit_build`, `extkit_audit`, `extkit_list_entrypoints` | `extkit.config.ts`, and also `extkit.config.json` / `.jsonc`, because any of them can list `modules` and `hooks`; bundler plugins. `webExt.binaries` and `webExt.chromiumArgs` decide which program `dev --open` starts and with what arguments |
| `extkit migrate` from WXT | `wxt.config.ts` is imported to read it (`src/migrate/wxt-migrate.ts`); if that fails it falls back to a static read and prints a warning |
| `extkit install` and `bun install` | Package install scripts of the project's dependencies |

There is no sandbox. A hostile `wxt.config.ts` runs when you migrate it. Read third-party projects before migrating them, or do it in a throwaway container.

**A JSON config is not safe data.** It can name modules, so `extkit build` on a project you did not write runs that project's code, whichever config file it uses. Only `extkit check-wxt` (and the MCP tool `extkit_check_wxt`) read a project without running it.

### Files a project controls (audit, December 2026)

What the tool reads from a project folder and where it goes. Not a guarantee about running a hostile project's code (above), but about the files that are not code:

| Read from the project | Used for | Result |
| --- | --- | --- |
| `.extkit/control-session.json` | Address and token of the dev control bridge | Fixed: it is ignored unless both addresses are loopback (`isLoopbackUrl`) |
| `outDir` in the config | The folder every build replaces | Fixed: an existing folder is replaced only when it is empty or already an extension build (`manifest.json`); `.git`, `node_modules`, `~/Documents` and files are refused. The project root, source folder, their parents and the filesystem root were already refused |
| `<profile>/DevToolsActivePort` | Debug port of the dev browser | Fine: read as a number and used only in `http://127.0.0.1:<port>`, and the file is deleted before the browser starts |
| Folders being zipped (`pack`, `zipDirectory`) | Contents of the store upload | Fine: symlinks are skipped, so a link to a file outside the folder is not included |
| Browser archives downloaded by `install-browser` | Unpacked into the browsers cache | Fine: every entry is checked and one that escapes the folder stops the install (`assertSafeArchiveEntry`) |
| Store ids and credentials | URLs and headers for the store APIs | Fine: the hosts are fixed in code, and the ids and credentials come from environment variables (`CWS_*`, `EDGE_*`, AMO), not from project files |
| `fetch` calls in `src/` | | Fixed hosts (store APIs) or `127.0.0.1` debug ports only |

## Packing and publishing

| Threat | Mitigation |
| --- | --- |
| Shipping secrets in the zip | `zipDirectory` refuses `key.pem`, `.env` and `.env.*` and excludes source maps and tool metadata (`src/publish/pack.ts`); tested |
| Credentials leaking | Store credentials are read from environment variables only, never written to disk, and must not appear in logs or errors (`test/publish.test.ts`) |
| A tampered upload | Builds are reproducible with `SOURCE_DATE_EPOCH` and `extkit verify-determinism` compares two builds |
| Over-broad permissions reaching users | `extkit audit` and the build checks flag unused or escalated permissions, remote code, and CSP violations (`eval`, `new Function`) before packing |

**Residual risk:** a stolen store API credential can publish anything. Use the store's narrowest key, keep it in CI secrets, and prefer the `store-sandbox` environment for tests.

## Managed browsers (`src/browsers/install.ts`)

`extkit install chrome|firefox` downloads a browser into an isolated per-user cache.

- **Firefox:** the archive is checked against Mozilla's published SHA-256 sums.
- **Chrome for Testing:** downloaded over HTTPS from Google's published index. Google does not publish checksums, so there is no hash check. A compromise of that host or of your TLS trust would not be detected.
- Downloads are checked against their `Content-Length`.

## Telemetry

Off by default. `EXTKIT_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1` are always honoured. When opted in, events are stored locally and not sent anywhere.

## Supply chain

| Threat | Mitigation |
| --- | --- |
| A compromised runtime dependency | One runtime dependency (`oxc-parser`); the SBOM lists it |
| A tampered release | Published from CI with npm provenance, SHA-256 checksums and a CycloneDX SBOM; see [VERIFYING_RELEASES.md](VERIFYING_RELEASES.md) |
| A compromised GitHub Action | Every action is pinned by full commit SHA with a version comment |
| Excess workflow permissions | Every workflow except `mirror.yml` declares `permissions` (at the top, or on the job for `canary.yml` and `publish.yml`). `mirror.yml` declares none, so it gets the repository's default token permissions: set that default to read-only in the repository settings |
| Known code flaws and weak repository settings | CodeQL (`codeql.yml`) and OpenSSF Scorecard (`scorecard.yml`) run on the repository |

**Status of the 1.0 gates:** both workflows exist. They have not run on a public repository yet (Scorecard skips private repositories), so "clean" is not yet a verified claim. This line must be updated with real results before 1.0.

## Not covered

- A compromised developer machine or OS account.
- A malicious project (see [Running project code](#running-project-code)).
- The security of the extension you build. ExtKitJS checks for common mistakes (`extkit audit`), but a clean audit is not a security review of your extension.
- Browser or store vulnerabilities.
