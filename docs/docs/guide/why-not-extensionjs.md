# Why not Extension.js?

Extension.js is actively developed and aims for zero configuration: point it at a project and it builds. It uses Rspack and runs on Node.

## Stay on Extension.js if

- **You like its zero-config, browser-prefixed manifest style** and have no reason to change it.
- **You need Node.** extkit needs Bun 1.5 or newer.
- **You want its browser-launching and live-reload experience as it is.** extkit has its own `extkit dev` with hot content-script updates, but they are not the same tool.

## Move to extkit if

- **Build time matters.** On eight of Extension.js's own example projects (Extension.js 4.5.1), migrated with `extkit migrate`, cold builds were 4.9× to 21.6× faster with the same permissions and match patterns ([case studies](/guide/case-studies)). On the benchmark fixture, Extension.js 4.5.1 took 397 to 1,713 ms cold (first build slowest) and extkit 58 to 78 ms ([benchmarks](/guide/benchmarks)). Different fixtures, so read it as the order of magnitude.
- **You want a programmable build.** extkit has [modules](/guide/essentials/modules), typed hooks, a [control bridge](/guide/essentials/control-bridge) for live commands, and an [MCP server](/guide/essentials/mcp-server).
- **You want store tooling in the same CLI**: `audit`, `pack`, `publish`, `listing`, `safari`.

## Migration

`extkit migrate --from extension.js` converts the browser-prefixed manifest keys and the `src/` layout. Extension.js's own starter and its devtools extension are in our golden tests and build after migrating. See [Migrating from Extension.js](/guide/migration-from-extensionjs). The eight example projects above are in the [case studies](/guide/case-studies), built with Extension.js and again with extkit.
