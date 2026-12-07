# Configuration & Hooks

`extkit` supports zero-config projects as well as `extkit.config.ts`, `extkit.config.js`, `extkit.config.jsonc` (`Bun.JSONC.parse`), and `extkit.config.toml` (`Bun.TOML.parse`).

## `extkit.config.ts` Reference

```ts
import { defineConfig } from "extkitjs";

export default defineConfig({
  srcDir: "src",
  outDir: "dist/custom",
  browser: "chrome",
  manifestVersion: 3,
  bundler: "bun", // or "vite" escape hatch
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
