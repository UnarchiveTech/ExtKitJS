# extkit audit

```bash
extkit audit [dir]
```

Checks what a store reviewer, and your users, will see. It reads your code and the built manifest and reports problems. Run it before a release; `pack` and `publish` run it for you.

```text
$ extkit audit --json
{
  "ok": true,
  "detectedApis": [],
  "declaredPermissions": [],
  "suggestedPermissions": [],
  "unusedDeclaredPermissions": [],
  "escalatedPermissions": [],
  "escalatedHostPermissions": [],
  "findings": []
}
```

In a terminal it prints the same as a readable report. It exits with `1` when `ok` is false.

## What it checks

- A permission your code needs and the manifest lacks (`MISSING_PERMISSION`, with the file and line), and a permission declared but never used.
- What changed since the last release, when it knows the published manifest: new permissions and sites, the version not going up, and what users will be asked on update.
- A locale missing a key that another has, and invalid manifest fields for the manifest version.
- Code the store's content security policy blocks, such as `eval()`.
- W3C WebMCP (`defineAgentTool`) safety and schema rules (`WEBMCP_*`): invalid or duplicate names, missing descriptions or `inputSchema`, destructive/consequential tools missing `requestUserInteraction()` or `additionalProperties: false`, network calls missing `openWorldHint`, and DOM reads missing `untrustedContentHint`.

In `extkit listing`, permission justifications also cite exact `file:line (api)` call sites and check for AMO `data_collection_permissions` privacy drift (external `fetch()` origins or sensitive APIs accessed while declaring `required: ["none"]`).

Every finding code, its cause and its fix is in [Finding Codes](/guide/essentials/finding-codes). The release diff is explained in [Build Checks](/guide/essentials/build-checks#what-this-update-changes-for-users).

| Flag | Meaning |
| :--- | :--- |
| `--browser, -b`, `--mv` | Target browser and manifest version |
| `--prev <manifest>` | Compare with this earlier manifest |
| `--strict` | Warnings fail the run too |
| `--baseline <file>` | Ignore findings already listed in this file, so an old project can adopt the audit step by step |
| `--fix` | Add the missing permissions to your config |
| `--shrink` | List permissions that are declared but look unused. Nothing changes unless you also pass `--fix`, which removes them from `manifest.permissions` in your config |
| `--reviewer-notes` | Write `REVIEWER_NOTES.md`: each declared permission with the reason it is there and new ones marked, to paste into a store's review notes |
| `--json` | JSON output (the default when not in a terminal) |

## Mozilla's addons-linter

`extkit audit --addon-lint` also runs [`addons-linter`](https://github.com/mozilla/addons-linter), the checker AMO's review uses, on the Firefox build (unless you name another browser with `-b`; the linter only understands Firefox builds). Its errors, warnings and notices appear as findings with the code `AMO_LINT_<its code>`: an error fails the audit, a warning only with `--strict`. It is not a dependency of extkit: it is started with `bun x addons-linter`, so it is downloaded the first time you ask for it, and never otherwise.

## In CI

```bash
bunx extkitjs audit --strict
```

The exit code does the work: `0` passes, `1` fails the job.

## See also

- [Build Checks](/guide/essentials/build-checks): the same checks, on every build
- [Finding Codes](/guide/essentials/finding-codes)
- [`extkit doctor`](/cli/doctor)
