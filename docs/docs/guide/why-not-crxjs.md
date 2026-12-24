# Why not CRXJS?

CRXJS is a Vite plugin: you keep your Vite config, your Vite plugins and the Vite dev server, and it reads `manifest.json` to build the extension. It is actively maintained (version 3 of the plugin).

## Stay on CRXJS if

- **You want to stay inside Vite.** If your build is mostly Vite config and plugins, CRXJS is the smallest addition.
- **Your content scripts share a large framework with the popup.** CRXJS loads one shared chunk; extkit bundles a content script on its own. In the case studies this made extkit's output about 2× larger for React, Vue, Svelte and Solid projects that mount UI in a content script ([case studies](/guide/case-studies)).
- **You write `manifest.json` by hand and like it.** extkit generates the manifest from `entrypoints/`; the migration converts yours, but the workflow differs.

## Move to extkit if

- **Build time matters.** On the CRXJS playgrounds, cold builds were 2.4× to 9.4× faster, 5 of 5 projects with identical permissions and match patterns.
- **You want more than the build.** audit, pack, publish, Safari conversion, an MCP server and tests with a browser harness are part of the CLI.
- **You do not want a Vite dependency tree** in an extension project.

## Migration

`extkit migrate --from crxjs` reads `manifest.json` (or `manifest.config.ts`), creates entrypoints and config, and rewrites scripts. Vite plugins in your `vite.config.ts` are not copied; the migration tells you which ones it saw and whether extkit detects the framework itself (Vue, Svelte, Solid, Tailwind, UnoCSS) or needs `fromVitePlugin()`. See [Migrating from CRXJS & Vite](/guide/migration-from-crxjs).
