# Stability and versioning

ExtKitJS follows [semantic versioning](https://semver.org). This page says what that covers.

## What is public API

Public means anything you can import through a path in the `exports` field of `package.json`, plus the `extkit` command line and the shape of `extkit.config`:

| Import path | What it is |
| --- | --- |
| `extkitjs` | Build, dev, audit, pack, publish, migrate and test functions, `defineConfig`, module helpers |
| `extkitjs/client` | Runtime helpers for extension code (messaging, storage, content-script UI, and so on) |
| `extkitjs/frameworks`, `extkitjs/react`, `extkitjs/svelte-test` | Framework helpers |
| `extkitjs/storage`, `extkitjs/analytics` | Typed storage and analytics |
| `extkitjs/testing` (alias `extkitjs/test`) | Test helpers |
| `extkitjs/playwright` | `launchPlaywrightExtension` for Playwright tests; loads on Node and Bun |
| `extkitjs/modules`, `extkitjs/modules/*` | Module authoring API and the first-party modules |

Everything else is internal, even if it is reachable by a deep import such as `extkitjs/dist/...`. Internal code can change in any release.

## What the version number means

- **Patch** (1.2.3 → 1.2.4): bug fixes, with no change to exported names, option names, CLI flags or emitted manifest keys.
- **Minor** (1.2.x → 1.3.0): new exports, new options, new flags, new checks that default to a warning. Existing code keeps working.
- **Major** (1.x → 2.0.0): removing or renaming an export, option or flag, changing a default, raising the minimum Bun or Node version, or a check that now fails builds that passed before.

Before 1.0, minor versions may include breaking changes. They are listed under "Breaking" in the changelog.

## How it is enforced

`test/public-api.test.ts` compares the exported names of every entry point with `test/public-api.snapshot.json`. A removed name fails the test. A new name fails it too, until the snapshot is regenerated on purpose:

```bash
UPDATE_API=1 bun test test/public-api.test.ts
```

The diff of that file in a pull request is the API change, so reviewers can see it.

## Deprecation

A feature is deprecated for at least one minor release before it is removed. The deprecated export keeps working, is marked `@deprecated` in its type declaration with the replacement, and logs one warning when it is used at build time.

## Experimental

Anything documented as experimental is excluded from the rules above and may change in a minor release. Experimental features say so at the top of their docs page.

## Types

The published declarations contain no `any` in exported signatures. `unknown` is used where a value is genuinely open, such as the contents of a manifest you write yourself.

## See also

- [Upgrading](/guide/upgrading)
- [How It Works](/guide/how-it-works)
