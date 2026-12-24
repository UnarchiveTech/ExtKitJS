# Project commands: prepare, env, clean, listing

Four small commands that work on the project folder.

## `extkit prepare`

```bash
extkit prepare [dir]
```

Writes `.extkit/tsconfig.json` and `.extkit/types/imports.d.ts`: the types for `#imports` and for your i18n keys. It runs from the `postinstall` script of a new project. Run it yourself after you add or rename a key in `locales/`, because `dev` and `build` do not. See [TypeScript](/guide/essentials/typescript).

## `extkit env`

```bash
extkit env [dir]
```

Prints what extkit resolved for the project, as JSON: the folders (`rootDir`, `srcDir`, `entrypointsDir`, `outDir`), the browser and manifest version, `minify` and `dropConsole`, and every entrypoint it found, with its kind, name and source file. Use it to check why a file is or is not picked up as an entrypoint. It takes `--browser` and `--mv` like the other commands.

## `extkit clean`

```bash
extkit clean [dir] [--profile]
```

Deletes the output folder of the selected target, for example `.extension/chrome-mv3`. Other targets in `.extension/` stay. It prints what it removed:

```json
{ "cleaned": [".../.extension/chrome-mv3"] }
```

With `--profile` (or `--all`) it also deletes the browser profiles that `extkit dev --open` created under `.extkit/` (`profile-chrome`, `profile-firefox`, `profile-safari`, `profile-firefox-android`). That signs you out of anything you logged in to in the dev browser. It refuses to delete an `outDir` that is the project folder, the source folder, a folder that contains them, or the filesystem root, so a wrong `outDir` in the config cannot wipe your work.

## `extkit listing`

```bash
extkit listing [dir] [--write]
```

Prints a store submission summary in Markdown, built from the manifest and the audit: the target, the audit status, the default locale, a short description, a **justification for each permission**, the host permissions, the icons, and a table of the locales with the length of each name and description against the store limits. Paste the permission justifications into the store's review form.

With `--write` it saves the text to `STORE_LISTING.md` in the project folder instead of printing it.

The text is a draft from your manifest. The short description in a new project is a placeholder, so write the real one in your locale files.
