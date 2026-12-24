---
description: "Which tool you are moving from, which --from flag to use, and which page covers it. Ten tools are supported."
---

# Migrating to ExtKitJS

`extkit migrate` moves an existing extension project to ExtKitJS. It supports ten tools. Find yours in the table, then follow the page it links to.

## Find your tool

| You use | Flag | Guide |
| :--- | :--- | :--- |
| WXT | `--from wxt` | [Migrating from WXT](/guide/migration-from-wxt) |
| Plasmo | `--from plasmo` | [Migrating from Plasmo](/guide/migration-from-plasmo) |
| Extension.js | `--from extension` (alias `extension.js`) | [Migrating from Extension.js](/guide/migration-from-extensionjs) |
| CRXJS | `--from crxjs` | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#crxjs-from-crxjs) |
| Vite Web Extension | `--from vite-web-extension` | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#vite-web-extension-from-vite-web-extension) |
| Bedframe | `--from bedframe` | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#bedframe-from-bedframe) |
| webextension-toolbox | `--from webextension-toolbox` (alias `toolbox`) | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#webextension-toolbox-from-webextension-toolbox) |
| rollup-plugin-chrome-extension | `--from rollup-chrome-extension` (alias `rollup`) | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#rollup-plugin-chrome-extension-from-rollup-chrome-extension-alias-rollup) |
| Parcel | `--from parcel` | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#parcel-from-parcel) |
| chrome-extension-boilerplate-react-vite | `--from chrome-extension-boilerplate` (alias `boilerplate`) | [Migrating from CRXJS & Vite](/guide/migration-from-crxjs#chrome-extension-boilerplate-react-vite-from-chrome-extension-boilerplate-alias-boilerplate) |

If you leave out `--from`, extkit looks at your project and picks one. Pass the flag when you want to be sure.

## The same three steps for every tool

```bash
bunx extkit migrate . --dry-run   # 1. read the list of changes, nothing is written
bunx extkit migrate . --write     # 2. apply them
bunx extkit prepare && bunx extkit build   # 3. generate types and build
```

Commit before step 2, so the result is one diff you can review or undo. Read the `warnings` in the step 1 output: they name what extkit could not convert for you. Details of the command are on the [`extkit migrate`](/cli/migrate) page.

## Check the result

After you build, compare the new output with your old build using [`extkit parity`](/cli/verify). It lists what differs. The [Migration Case Studies](/guide/case-studies) show what that looked like on real projects, and the [Compatibility Matrix](/guide/compatibility-matrix) lists what each tool supports.

## Not on the list?

Open an issue with your project layout at [github.com/UnarchiveTech/ExtKitJS/issues](https://github.com/UnarchiveTech/ExtKitJS/issues). You can also start fresh with [`extkit init`](/cli/init) and move your source files into `entrypoints/` by hand: see [Entrypoints & Manifest](/guide/essentials/entrypoints).

## See also

- [`extkit migrate`](/cli/migrate)
- [Why not WXT?](/guide/why-not-wxt), [Why not Plasmo?](/guide/why-not-plasmo), [Why not Extension.js?](/guide/why-not-extensionjs), [Why not CRXJS?](/guide/why-not-crxjs)
