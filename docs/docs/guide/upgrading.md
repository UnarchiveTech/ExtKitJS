---
description: "How to move a project to a newer ExtKitJS version, and what to check after the upgrade."
---

# Upgrading

How to move a project to a newer extkit, and what to check afterwards.

## Before you start

1. **Read the [changelog](https://github.com/UnarchiveTech/ExtKitJS/blob/main/CHANGELOG.md).** Breaking changes are under "Breaking". Before 1.0, a minor version can contain one. After 1.0, only a major version does. See [Stability & Versioning](/guide/stability) for what counts as public.
2. **Commit your work.** Then an upgrade is one diff you can revert.
3. **Check Bun.** extkit needs Bun 1.5.0 or newer (`bun --version`).

## Upgrade

```bash
bun add -d extkitjs@latest      # or a specific version, e.g. extkitjs@1.2.0
bun install
bunx extkitjs prepare           # regenerate the types in .extkit/types
bunx extkitjs doctor            # check the project; add --fix for the safe repairs
bunx extkitjs build --all       # build every browser
bunx extkitjs audit             # check permissions and what changed for users
```

`doctor` is the useful one: it tells you about a missing type file, a `.gitignore` that lacks an entry, or a permission your code uses and the manifest lacks.

Then run your tests (`bunx extkitjs test`) and load the build once by hand.

## What a new version can change

A new version can make a build fail that passed before in these ways. Each says how to fix it:

- **A new check.** A check that is a warning in one minor can become an error in a major. The message names the finding code, the file and the fix. Look it up in [Finding Codes](/guide/essentials/finding-codes). To get past it while you fix it, add the code to `checks.ignore`. See [Build Checks](/guide/essentials/build-checks).
- **A stricter default for `MISSING_PERMISSION`.** A build stops when your code calls an extension API whose permission is not in the manifest. Add the permission, move it to `optional_permissions`, or run `extkit audit --fix`. To keep the old behaviour while you fix it, set `checks: { failOn: [] }`.
- **New types.** Option types are strict: with `exactOptionalPropertyTypes`, an optional property that accepts `undefined` says so. If your config or hook passes `undefined` explicitly where a property is not declared to accept it, TypeScript now says so. Leave the property out instead.
- **A new output folder.** Builds go to `dist/<browser>-mv<n>` instead of the hidden `.extension/`. Change `.extension` to `dist` in your scripts, CI and `.gitignore`, and delete the old folder; the build says so once if it finds it. To keep a folder of your own, set `outDir`.
- **A renamed generated file.** If something of yours reads a file extkit generates, such as the dev reload client (`extkit-reload.js`, formerly `__extkit_reload.js`), use the name in the changelog. Your own code should not depend on generated names.

## Deprecations

A feature is deprecated for at least one minor release before it is removed. It keeps working, its type says `@deprecated` with the replacement, and using it prints one warning during the build. Fix warnings when you see them and the next major will not surprise you.

## If something goes wrong

- **Weird build output after upgrading.** Run `extkit clean`, then build again.
- **Types out of date.** Run `extkit prepare`.
- **A config option no longer works.** The changelog says what replaced it. `extkit doctor` loads your config and reports problems with it.
- **You need the old version.** `bun add -d extkitjs@<old version>` and `bun install`. Your lockfile in git also records it.

## See also

- [Stability & Versioning](/guide/stability)
- [How It Works](/guide/how-it-works)
- [Finding Codes](/guide/essentials/finding-codes)
