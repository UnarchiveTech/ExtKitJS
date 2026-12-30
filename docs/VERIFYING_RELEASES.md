# Verifying ExtKitJS releases

Every tagged release is built and published by [`.github/workflows/publish.yml`](../.github/workflows/publish.yml) from a clean GitHub-hosted runner using npm trusted publishing (OIDC). No long-lived npm token exists.

## What each release provides

| Artifact | Where | Purpose |
| :--- | :--- | :--- |
| npm provenance attestation | npm package page ("Provenance") | Links the tarball to the exact commit and workflow run that built it |
| `extkitjs-<version>.tgz` + `SHA256SUMS` | `release-artifacts` workflow artifact | Lets you compare the published tarball against the CI-built one |
| `sbom.cdx.json` (CycloneDX) | `release-artifacts` workflow artifact | Production dependency inventory |

> Provenance is only attached once the repository is public (npm rejects it for private repositories). Until then, releases are published without it.

## Verify a release

1. **Check provenance** (public releases):
   ```bash
   npm audit signatures
   ```
   or open the package on npmjs.com and confirm the "Provenance" badge points at this repository and the tag you expect.

2. **Compare the checksum** with the one in the workflow run's step summary:
   ```bash
   npm pack extkitjs@<version> --silent
   sha256sum extkitjs-<version>.tgz
   ```

3. **Inspect the SBOM** from the same workflow run: the only production dependency should be `oxc-parser` (plus its platform binaries).

## What the pipeline checks before publishing

- Type-check (`tsc --noEmit`, including tests) and lint.
- The full test suite with the global coverage floor (`bun run coverage`).
- A real Chrome end-to-end test on Linux (`bun run test:e2e`).
- CodeQL and OpenSSF Scorecard run on every push and on a schedule.
- Every GitHub Action is pinned to a full commit SHA.

## VirusTotal scan

After a release is published, the pipeline scans the npm tarball with [VirusTotal](https://www.virustotal.com) (`scripts/virustotal-scan.ts`) and writes the verdict and report link into the run's summary. It looks the file up by its SHA-256 first and uploads only a tarball VirusTotal has never seen, which is the public npm package, so nothing private leaves the build. The step needs a `VT_API_KEY` repository secret and is skipped without one. It fails the run if any engine calls the tarball malicious. A clean result is one more signal and does not prove the package is safe; the checksum and provenance above remain the way to verify what you installed.

## Reporting a problem

If a published artifact does not match its provenance or checksum, report it privately via the process in [SECURITY.md](../SECURITY.md).
