# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.0-canary.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public issue for security vulnerabilities.

Report privately through [GitHub Security Advisories](https://github.com/UnarchiveTech/ExtKitJS/security/advisories/new). Include:

- A description of the vulnerability and affected files/commands
- Steps to reproduce or a minimal proof of concept
- Any suggested fix or mitigation

This is a small team; we triage reports on a best-effort basis and will coordinate disclosure with you before publishing a fix or advisory.

## Security & Privacy Guarantees in ExtKitJS

- **Local-first telemetry:** Telemetry is disabled by default (`EXTKIT_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1` are always honored) and stored locally when opted in.
- **Control bridge:** The `extkit dev` control bridge binds strictly to `127.0.0.1`, requires a per-session bearer token stored in `.extkit/control-session.json` (mode `0600`), compares tokens in constant time, and rejects non-loopback `Host` headers (DNS rebinding) and web `Origin`s other than loopback or extension pages. See [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
- **Store audit:** `extkit audit` checks for MV3 CSP violations (`eval`, `new Function`), remote code, and permission escalations before packaging or publishing.
- **Releases:** published from CI via OIDC with SHA256 checksums and an SBOM; see [docs/VERIFYING_RELEASES.md](docs/VERIFYING_RELEASES.md).
