# Environment Variables & Build Constants

Your code can read a few values that extkit fills in while it builds, and you can add your own. They are replaced in the code at build time, so nothing is read from the environment when the extension runs.

## Built-in constants

| Constant | Value |
| :--- | :--- |
| `import.meta.env.BROWSER` | `chrome`, `firefox`, `safari`, `edge`, `opera` or `firefox-android` |
| `import.meta.env.MANIFEST_VERSION` | `2` or `3` |
| `import.meta.env.MODE` | `development` (in `extkit dev`) or `production` |
| `import.meta.env.DEV` / `import.meta.env.PROD` | `true` or `false`, from the mode |
| `import.meta.env.ENTRYPOINT` | The name of the entrypoint being built, such as `popup` or `background` |
| `process.env.NODE_ENV` | The same as `MODE` |

```ts
if (import.meta.env.BROWSER === "firefox") {
  // only in the Firefox build
}
if (import.meta.env.DEV) console.log("running in extkit dev");
```

Because the values are replaced, each browser's build has the other browsers' branches removed. A page that reads `import.meta.env.BROWSER` gets its own output for each browser; pages that do not read it are built once and shared.

`--mode` accepts `development` or `production`. Another name is rejected with exit code `2`.

## Your own values: `define`

Put values in `define` in `extkit.config.ts`. Read from `process.env` there to pick them up from the shell or from CI:

```ts
// extkit.config.ts
import { defineConfig } from "extkitjs";

export default defineConfig({
  define: {
    "import.meta.env.API_URL": process.env.API_URL ?? "https://dev.example.com",
    "process.env.FEATURE_X": true,
  },
});
```

```ts
// in your code
fetch(import.meta.env.API_URL + "/items");
```

```bash
API_URL=https://api.example.com bunx extkitjs build
```

A string becomes a string in the code. A boolean or a number stays one. A value that already looks like JSON (`"true"`, `"null"`, or text starting with `"`, `{` or `[`) is used as written.

## `.env` files

extkit reads `.env`, `.env.local` and `.env.production` from the project folder, with the shell's variables taking precedence. **It inlines only the variables whose names start with `PLASMO_PUBLIC_`**, as `process.env.NAME` and `import.meta.env.NAME`, so a project moved from Plasmo keeps working. Every other variable in a `.env` file stays out of the bundle.

That is deliberate: a value in the bundle ships to every user and can be read from the installed extension. A variable such as `SECRET` in `.env` cannot reach the build by accident.

To use any other `.env` value in your code, name it in `define`:

```ts
define: {
  "import.meta.env.API_URL": process.env.API_URL, // set by the shell, or by `bun --env-file`
},
```

Bun loads the `.env` file of the folder you run the command in, so `process.env.API_URL` in `extkit.config.ts` sees it when you run `extkit` from the project folder. If you run `extkit build ./my-extension` from another folder, that folder's `.env` is used instead, not the project's. In CI, set the variable in the job instead.

Two things to know:

- `import.meta.env.SOMETHING` or `process.env.SOMETHING` that is **not** built in, in `define` or `PLASMO_PUBLIC_*` is left in the code as written. The browser has no `import.meta.env`, so the value is not what you expect. If a constant is undefined at runtime, add it to `define`.
- Editing `.env`, `package.json`, `tsconfig.json` or `extkit.config.ts` makes `extkit dev` rebuild everything, because any of them can change what every file compiles to.

## Never put a secret in the bundle

Store credentials (`CWS_*`, `AMO_*`, `EDGE_*`, `APPSTORE_*`) are read by `extkit publish` from the shell only. They are not constants in your code and should never be put in `define`. See [Environment & Store Credentials](/guide/essentials/environment-and-credentials).

## See also

- [Configuration & Hooks](/guide/essentials/configuration)
- [Target Browsers](/guide/essentials/target-browsers): per-browser code
- [Migrating from Plasmo](/guide/migration-from-plasmo)
