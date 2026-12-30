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

## Built but not yet proven

Code that exists and has unit tests, but has not been run against the real thing. Do not describe these as verified.

- **Source archive with installed private packages (`sourcePackages`).** Only a linked package (`bun pm pack`) was packed for real. The installed-package path (`npm pack name@version`) needs the npm registry, and npm blocks it for now. Waiting on an answer from npm support; when it is fixed, run it once against a real private package and tick this off.
- **`addons-linter` output.** The parser was run on real output from addons-linter 10.17.0 against the 1Click Temp Mail Firefox build (0 errors, 15 warnings). A fresh install of addons-linter (not the cached copy) has not been tried, for the same npm reason.
- **Firefox "not ready after launch".** The startup hardening (`src/testing/firefox-ready.ts`) could not be reproduced as a failing case. It needs the reporter to retest across many launches.
- **`extkit dev --split`.** Checked in a pseudo-terminal and in the app's terminal panel. Not yet in iTerm, Terminal.app over SSH, or Windows Terminal.
- **Relay calls into frames and documents.** Unit-tested with a fake browser and compared with Addon Bone's relay (timeouts, failure kinds, document ids). Not run in a real Chrome or Firefox with real frames.
- **Firefox minimum version.** The default `strict_min_version` is 128, but `data_collection_permissions` is only understood from Firefox 140 (142 on Android); `addons-linter` warns about it. The default is kept so older Firefox users are not cut off; revisit when 128 falls out of use.

## Explicitly deprioritized

- More browser targets until the existing ones are fully tested.
- More migrators until the existing ones have golden tests.
- Compatibility layers for other build tools.
