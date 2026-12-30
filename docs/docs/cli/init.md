# extkit init

```bash
extkit init [dir] [--template <name>]
```

Creates a new extension project in `dir` (the current folder if you leave it out). In a terminal, with no `--template`, it asks a few questions. With a `--template`, or when its output is not a terminal, it does not ask.

```text
$ extkit init app --template vanilla-ts --json
{
  "rootDir": "/work/app",
  "template": "vanilla-ts"
}
```

The project it creates has `entrypoints/`, `locales/`, `extkit.config.ts`, `package.json` and `tsconfig.json`. Then:

```bash
cd app
bun install
bunx extkitjs dev --open
```

| Flag | Meaning |
| :--- | :--- |
| `--template, -t <name>` | `vanilla-ts` (default), `react-ts`, `vue-ts`, `svelte-ts`, `solid-ts`, `webmcp` or `workflow` |
| `--native-host` | Set the project up for native messaging |
| `--target huawei-desktop` | Add what a HarmonyOS desktop build needs |
| `--ci` | Also write `.github/workflows/store-publish.yml` (build, audit, pack, publish to Chrome, Firefox and Edge; actions pinned by SHA) |
| `--force, -f` | Write into a folder that is not empty |
| `--json` | Print the result as JSON |

It adds a `build-for-amo` script to `package.json`, which Firefox's source review uses. See [Publishing](/guide/essentials/publishing#firefox-source-code-review).

## See also

- [Installation](/guide/installation)
- [Project Structure](/guide/essentials/project-structure)
- [Frontend Frameworks](/guide/essentials/frontend-frameworks)
