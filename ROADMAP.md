# ExtKitJS Roadmap

Where ExtKitJS is going. The short version: trust and safety first, then reach, developer experience and ecosystem, then 1.0.

**Positioning:** a fast extension toolchain with one runtime dependency, a migration path from other frameworks, and built-in store-safety tooling (`audit`, `parity`, `publish`).

**Guiding rule:** trust before features. Tests, security and release checks come before new scope.

---

## Phase 1: Trust and safety

- Control bridge hardening (Origin and Host checks, constant-time token compare, first-frame WebSocket auth). Threat model in `docs/THREAT_MODEL.md`.
- Tests for `publish`, `mcp-server`, `devices`, `storage`, `rpc`, `i18n`, with a coverage floor that only goes up.
- 3-OS CI, real-browser end-to-end jobs, SHA-pinned Actions, SBOM and checksums, release verification (`docs/VERIFYING_RELEASES.md`), VirusTotal scan of release tarballs.
- CodeQL and OpenSSF Scorecard workflows.

## Phase 2: Reach

- Runtime decision: stay Bun-native with a Node launcher (`docs/NODE_SUPPORT.md`).
- A typed public API without `any`, with a semver policy (`docs/docs/guide/stability.md`).

## Phase 3: Developer experience

- Published reload and HMR support table, per entrypoint type.
- Content-script hot update without a full extension reload.
- Managed browsers (`extkit install chrome|firefox`) and `--chromium-binary` / `--gecko-binary`.
- Multi-browser `dev`, live reload, popups and extension pages in Chrome, Edge, Opera and Firefox.
- Every `init` template is built in CI.

## Phase 4: Ecosystem and growth

- Module system with first-party modules (`extkitjs/modules/auto-icons`, `/analytics`, `/i18n`) and a "write a module" guide.
- AI tooling: `SKILL.md`, MCP server, "AI Access" docs.
- Migration tools and case studies with reproducible benchmarks (`bench/`, weekly CI).
- Community files, issue forms, showcase page.
- Store coverage: `publish` against Chrome, AMO and Edge; Safari through Xcode.

## Phase 5: 1.0 criteria

Do not tag 1.0 until all are true:
- [x] Coverage floor enforced in `scripts/check-coverage.ts`.
- [ ] 3-OS CI plus real-browser end-to-end, green for 30 days.
- [~] Threat model published; CodeQL and Scorecard clean (not yet verified).
- [x] Runtime support decision shipped.
- [~] HMR and reload support table published and tested live.
- [x] Public API frozen and typed; semver policy documented.
- [ ] At least one external extension shipped to a store with ExtKitJS.

## Explicitly deprioritized

- More browser targets until the existing ones are fully tested.
- More migrators until the existing ones have golden tests.
- Compatibility layers for other build tools.
