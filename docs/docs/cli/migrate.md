# extkit migrate

```bash
extkit migrate [dir] [--from <framework>] [--write] [--keep-output-dir] [--bun-check] [--wrap-vite-plugins] [--mv2-to-mv3]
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
| `--wrap-vite-plugins` | WXT only. Add the project's own Vite plugins to `extkit.config.ts` inside `fromVitePlugin()`, with their imports, instead of only listing them. |
| `--bun-check`, `--no-bun-check` | Switch `tsc --noEmit` scripts in package.json to `bun check`, Bun's own type checker (the same errors, much faster), or leave them. Without either, a terminal asks when you write. Only plain `tsc --noEmit` commands change; ones with other flags are left alone. Without a terminal the report only suggests it. |
| `--mv2-to-mv3` | Also convert a Manifest V2 project to V3 |

On a small WXT project, `--write` added `extkit.config.ts` and added `extkitjs` to `devDependencies`. It left `wxt.config.ts` and the `wxt` dependency where they were, so you can compare, and then remove them yourself.

Commit before you run it with `--write`, so the result is one diff you can review or revert.

`--verify` runs the whole check after migrating: prepare and build, a comparison with the old output, a real-browser smoke test and your own tests (`--no-smoke` and `--no-tests` skip those two). A difference that comes only from the bundler, such as the background as a module, is noted but does not fail the check. The tests run with `NODE_ENV=test`, through the `test` script in `package.json` when there is one (so flags such as `--isolate` apply), and with plain `bun test` when there is not. A migration also moves an older canary pin of `extkitjs` (`^1.0.0-canary.63`) to the version that is running. It prints each check and ends with `MIGRATION VERIFIED` or `MIGRATION NOT VERIFIED`, and exits `1` when it fails. Checks that could not run (no browser installed, no old output to compare) are named, not counted as passed.

Then run `bun install`, `extkit prepare` and `extkit build`, and compare the output with the old build using [`extkit parity`](/cli/verify). The guides cover what each framework needs: [WXT](/guide/migration-from-wxt), [Plasmo](/guide/migration-from-plasmo), [Extension.js](/guide/migration-from-extensionjs) and [CRXJS](/guide/migration-from-crxjs).

## Where the build goes

extkit builds into `dist/<browser>-mv<n>`, a folder that shows in Finder and in the browser's "Load unpacked" dialog. A hidden old folder (WXT's `.output`) moves to `dist` without a question. When the old folder is a visible one (Plasmo's `build`) and you run `--write` in a terminal, migrate asks whether to keep it or switch; pressing Enter keeps it.

- **Switch:** package.json scripts that name the old folder (`build/chrome-mv3-prod` becomes `dist/chrome-mv3`) are rewritten, and `dist/` is added to `.gitignore`. Files migrate does not touch, such as CI workflows, are listed in `warnings` with their line numbers.
- **Keep:** `outDir: ".output/{{browser}}-mv{{manifestVersion}}"` is added to `extkit.config.ts`, so scripts and CI go on working. Pass `--keep-output-dir` to choose this without being asked.

Without a terminal (CI), or without `--write`, there is no question: the report shows the switch (use `--keep-output-dir` to keep the old folder). Old folders stay on disk until you delete them or run `extkit clean`.
