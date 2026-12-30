# extkit doctor

```bash
extkit doctor [dir]
```

Checks that the project and your machine are set up to build: the configuration loads, the generated types exist, `.gitignore` covers `node_modules`, `dist` and `.extkit`, and the code calls no API whose permission is missing. It exits with `1` when a check fails.

```text
$ extkit doctor --json
{
  "ok": true,
  "checks": [
    { "name": "config", "status": "pass", "message": "Config loaded (chrome MV3, entrypoints=...)" },
    { "name": "prepared-types", "status": "pass", "message": ".extkit/types/imports.d.ts present" },
    { "name": "gitignore", "status": "pass", "message": ".gitignore covers node_modules, dist and .extkit" },
    { "name": "permissions", "status": "pass", "message": "Every API the code calls has its permission" }
  ]
}
```

(Shortened. Your output lists every check.)

## `--fix`

`extkit doctor --fix` repairs what is safe to repair and says what it changed:

- generates the missing types (`extkit prepare`),
- adds the missing entries to `.gitignore` (and creates it in a git repository),
- adds the permissions your code needs to the config,
- runs `bun install` when a required package is missing.

It never deletes a file and never edits your code. Run it, then read the diff.

| Flag | Meaning |
| :--- | :--- |
| `--fix` | Apply the safe fixes |
| `--browser, -b`, `--mv` | Target browser and manifest version |
| `--json` | JSON output (the default when not in a terminal) |

Every check name and what to do about it is in [Finding Codes](/guide/essentials/finding-codes).

## See also

- [`extkit audit`](/cli/audit)
- [FAQ](/guide/faq)
