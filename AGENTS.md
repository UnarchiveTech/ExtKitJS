# AGENTS.md

Rules for AI coding agents (and humans) working in this repository.

## Git workflow
- Work on the `main` branch only. Do **not** create new branches or git worktrees.
- Make changes directly on `main`.
- Never add a `Co-Authored-By` line, or any Claude/AI attribution, to commit messages or pull request descriptions.
- Do not push, force-push or open PRs unless explicitly asked. Commit locally and stop; do not suggest pushing.
- Commit real code changes (source and tests). Do not create docs-only commits as work product.

## Before every commit
1. Dependencies must be the latest releases. Run `bun outdated` in the root, `examples/*`, `bench/fixture`, `docs` and `website`, and update anything outdated.
2. GitHub Action versions in `.github/workflows/*` and `.forgejo/workflows/*` must be the latest tags **and pinned to the full commit SHA** with the tag in a trailing comment (`uses: owner/repo@<sha> # vX.Y.Z`). Resolve with `git ls-remote --tags https://github.com/<owner>/<repo>` (use the peeled `^{}` SHA for annotated tags).
3. CI pins Bun to the latest **released** version (check the `oven-sh/bun` tags). A locally installed canary is not a release.
4. All of these must pass:
   ```bash
   bun run typecheck:tsc
   bun lint src
   bun run coverage   # tests + global coverage floor (scripts/check-coverage.ts)
   bun run build:cli
   ```
   Optional real-browser check: `bun run test:e2e` (needs Chrome 137+); `bun run test:e2e:edge` and `bun run test:e2e:opera` run the dev launch, reload, navigate and eval checks in Edge (139+) and Opera (CI runs the Edge one on Linux, macOS and Windows).

## Project conventions
- Runtime: Bun only (`engines.bun >= 1.5.0`). Keep runtime dependencies minimal; `oxc-parser` is currently the only one. Do not add a runtime dependency without a clear reason.
- Do not use `eval` or `new Function`. To load bundled config use `evaluateCjsBundle` in `src/util/eval-bundle.ts`.
- Control bridge and dev server changes must keep the Host/Origin checks and constant-time token comparison; update `docs/THREAT_MODEL.md` when the security surface changes.
- Never log or include credentials (store API keys, tokens) in error messages; `test/publish.test.ts` asserts this.
- Coverage floors live in `scripts/check-coverage.ts`; raise them when coverage improves, never lower them.
- New behavior needs a test. Tests live in `test/`, are type-checked, and should clean up their temp directories.
- Declaration output uses `tsconfig.build.json` (src only); keep `test/` out of emitted `dist/`.
- Direction and priorities are in `ROADMAP.md`; security design is in `SECURITY.md` and `docs/THREAT_MODEL.md`.
