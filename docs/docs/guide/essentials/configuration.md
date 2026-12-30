# Configuration & Hooks

`extkit` supports zero-config projects as well as `extkit.config.ts`, `extkit.config.js`, `extkit.config.jsonc` (`Bun.JSONC.parse`), and `extkit.config.toml` (`Bun.TOML.parse`).

## `extkit.config.ts` Reference

```ts
import { defineConfig } from "extkitjs";

export default defineConfig({
  srcDir: "src",
  outDir: "build/{{browser}}", // default: dist/<browser>-mv<n>
  keepPreviousBuild: true, // optional: keep the build before this one as dist/<browser>-mv<n>-backup
  background: { type: "module" }, // optional: "module" or "classic"; by default a classic script unless it needs a module
  browser: "chrome",
  manifestVersion: 3,
  bundler: "bun", // or "vite" escape hatch
  minifier: "bun", // or "oxc" for a second, smaller minify pass (see below)
  reactCompiler: true,
  plugins: [],
  hooks: {
    "build:before": (config) => {
      console.log("Building for", config.browser);
    },
    "build:manifestGenerated": (manifest, config) => {
      manifest.version_name = `${manifest.version}-${config.browser}`;
    },
    "build:done": (result) => {
      console.log(`Built ${result.outputs.length} files in ${result.durationMs}ms`);
    },
  },
  manifest: ({ browser, manifestVersion, mode }) => ({
    name: "My Extension",
    version: "1.0.0",
    permissions: ["storage"],
  }),
});
```

The config file may also be `extkit.config.js`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.jsonc`, `.json` or `.toml`. A script file can export the object, or a function (sync or async) that returns it; the function receives `{ command: "build", mode }`. A file that exports anything else stops the build with an error that names it.

## Background script: classic or module

A Manifest V3 background (a service worker in Chrome, `scripts` in Firefox) is built as a **classic script**, with no `export` and no `"type": "module"` in the manifest. A classic script starts faster than an ES module, so the background wakes sooner after it has been stopped.

It becomes a module on its own when it has to: it uses top-level `await`, calls `import()` that the bundle cannot include, or your project uses the locale packer plugin. The manifest then says `"type": "module"`. To decide yourself, set `background: { type: "module" }` (always a module) or `background: { type: "classic" }` (always a classic script; the build fails if the code needs a module). Manifest V2 is always classic.

## Smaller output with the Oxc minifier

Bun's minifier leaves some `if`/`return` chains as statements and reuses fewer variable names than Oxc's, so the same code comes out a few percent larger than from Rolldown-based tools (tracked upstream in [oven-sh/bun#49559](https://github.com/oven-sh/bun/issues/49559)). `minifier: "oxc"` runs Oxc's minifier over the finished JavaScript after Bun has minified it:

```bash
bun add -d oxc-minify
```

```ts
export default defineConfig({ minifier: "oxc" });
```

On a real Svelte 5 extension (4.7 MB of JavaScript) it made the JavaScript `3.2%` smaller (`5.5%` gzipped) and cost about `0.4 s` of a `1.7 s` build. The pass only changes a file when the result is smaller and parses again; otherwise the file stays as Bun wrote it, and a warning says why. Notes:

- `oxc-minify` is not installed with extkit. Without it, a production build with `minifier: "oxc"` stops with the install command.
- It does nothing in dev builds, where nothing is minified, and it is skipped (with a warning) when `sourcemap` is on, because the maps would no longer match.
- Modules and classic scripts are each minified as what they are, so a content script keeps its top-level names.
- It also removes dead branches that Bun's minifier keeps. Bun leaves `if (DEV) { ... }` in the output when `DEV` is a `const` imported from another file, so code that a library gates on an imported flag (Svelte does this through `esm-env`) stays in production builds; `minifier: "oxc"` drops it (tracked upstream in [oven-sh/bun#49454](https://github.com/oven-sh/bun/issues/49454)). On a small test extension, a background and a content script that both checked an imported `DEV = false` kept the branch with `"bun"` and lost it with `"oxc"`. We have not measured how much this removes from a real Svelte build.
- The default stays `"bun"`. Test your extension once with `"oxc"` before you ship it; we loaded the migrated Svelte extension in Chrome with and without the pass and the pages, console and service workers matched.

## Modules

`modules` takes reusable pieces of configuration (auto-icons, analytics and i18n ship with extkit). See [Modules](/guide/essentials/modules), including how to write one.

## Runtime App Config (`defineAppConfig` / `useAppConfig`)

Share typed runtime settings between your app config and extension entrypoints:

```ts
// app.config.ts
import { defineAppConfig } from "#imports";

export default defineAppConfig({
  apiBaseUrl: "https://api.example.com",
  featureFlags: { webmcp: true },
});
```

```ts
// entrypoints/popup/main.ts
import { useAppConfig } from "#imports";

const config = useAppConfig();
console.log(config.apiBaseUrl);
```

## Asset Import Queries

`extkit` includes built-in `createQueryImportsPlugin()` and `createJsoncPlugin()` loaders:

- `import cssText from "./panel.css?inline"` - imports processed text inline.
- `import rawShader from "./shader.glsl?raw"` - imports raw file contents as a string.
- `import rules from "./settings.jsonc"` - parses JSONC with comments via `Bun.JSONC.parse()`.

## Vite Plugin Compatibility

Reuse existing Vite plugins inside `Bun.build()` with `fromVitePlugin()`, or opt into `bundler: "vite"` if a plugin relies on Vite-only lifecycle hooks (`configureServer`, `generateBundle`, `transformIndexHtml`).

## See also

- [Environment Variables & Build Constants](/guide/essentials/environment-variables)
- [TypeScript](/guide/essentials/typescript)
- [Modules](/guide/essentials/modules)
- [Project Structure](/guide/essentials/project-structure)
