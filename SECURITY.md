# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.0-canary.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately via GitHub Security Advisories or by contacting the maintainers directly. Include:

- A description of the vulnerability and affected files/commands
- Steps to reproduce or a minimal proof of concept
- Any suggested fix or mitigation

We aim to acknowledge reports within 48 hours and publish a fix or advisory as quickly as possible.

## Security & Privacy Guarantees in ExtKitJS

- **Local-first telemetry:** Telemetry is disabled by default (`EXTKIT_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1` are always honored) and stored locally when opted in.
- **Control bridge:** The `extkit dev` control bridge binds strictly to `127.0.0.1` and requires a per-session bearer token stored in `.bunext/control-session.json`.
- **Store audit:** `extkit audit` checks for MV3 CSP violations (`eval`, `new Function`), remote code, and permission escalations before packaging or publishing.
