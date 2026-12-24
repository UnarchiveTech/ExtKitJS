# extkit migrate

```bash
extkit migrate [dir] [--from <framework>] [--write] [--keep-output-dir] [--mv2-to-mv3]
```

Moves a project from any of ten tools (WXT, Plasmo, Extension.js, CRXJS and six more) to extkit. **Without `--write` it changes nothing.** It prints the list of changes it would make, as JSON, and you read it first.

```text
$ extkit migrate --from wxt
{ "framework": "wxt", "dryRun": true, "actions": [
    { "kind": "create", "to": ".../extkit.config.ts", "description": "Generate extkit.config.ts from wxt.config.*" },
    { "kind": "transform", "to": ".../package.json", "description": "Add extkitjs to devDependencies ..." } ],
  "warnings": [] }

$ extkit migrate --from wxt --write
```

Read `warnings` before you write. They name what extkit could not convert for you.

| Flag | Meaning |
| :--- | :--- |
| `--from <framework>` | `wxt`, `plasmo`, `extension.js`, `crxjs`, `vite-web-extension`, `bedframe`, `webextension-toolbox`, `rollup-chrome-extension`, `parcel` or `chrome-extension-boilerplate`. When left out, extkit works it out from the project. See [Migrating to ExtKitJS](/guide/migration-overview) |
| `--write` | Apply the changes |
| `--keep-output-dir` | Keep building into the old tool's folder (`.output` for WXT, `build` for Plasmo, `dist` for the rest). extkit writes `outDir` into `extkit.config.ts` for it |
| `--mv2-to-mv3` | Also convert a Manifest V2 project to V3 |

On a small WXT project, `--write` added `extkit.config.ts` and added `extkitjs` to `devDependencies`. It left `wxt.config.ts` and the `wxt` dependency where they were, so you can compare, and then remove them yourself.

Commit before you run it with `--write`, so the result is one diff you can review or revert.

Then run `bun install`, `extkit prepare` and `extkit build`, and compare the output with the old build using [`extkit parity`](/cli/verify). The guides cover what each framework needs: [WXT](/guide/migration-from-wxt), [Plasmo](/guide/migration-from-plasmo), [Extension.js](/guide/migration-from-extensionjs) and [CRXJS](/guide/migration-from-crxjs).

## Where the build goes

extkit builds into `.extension/<browser>-mv<n>`. When you run `--write` in a terminal, migrate asks whether to keep your old output folder or switch; pressing Enter switches.

- **Switch:** package.json scripts that name the old folder (`build/chrome-mv3-prod` becomes `.extension/chrome-mv3`) are rewritten, and `.extension/` is added to `.gitignore`. Files migrate does not touch, such as CI workflows, are listed in `warnings` with their line numbers.
- **Keep:** `outDir: ".output/{{browser}}-mv{{manifestVersion}}"` is added to `extkit.config.ts`, so scripts and CI go on working. Pass `--keep-output-dir` to choose this without being asked.

Without a terminal (CI), or without `--write`, there is no question: the report shows the switch. Old folders stay on disk until you delete them or run `extkit clean`.
