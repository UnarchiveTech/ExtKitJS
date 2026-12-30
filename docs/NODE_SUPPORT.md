# Runtime support: Bun, Node and CI

**Decision (Dec 2026): ExtKitJS stays Bun-native. Node-only machines can still invoke it through a thin launcher.**

## What works today

| Situation | Result |
| :--- | :--- |
| `bunx extkitjs ...` / `bun run extkit ...` | Runs directly on Bun. |
| `npx extkitjs ...` or an npm script on a machine with Node **and** Bun installed | `bin/extkit.mjs` runs on Node, finds Bun (`EXTKIT_BUN`, `PATH`, `~/.bun/bin`) and hands over. Output, exit codes and signals pass through. |
| `extkitjs/playwright` (the Playwright helper) imported by a test run on Node | Loads on Node: it uses no Bun API and builds by running the launcher above. It is a separate entry because `extkitjs/testing` and the rest of the package load on Bun only. |
| `deno run -A npm:extkitjs ...` | The launcher runs through Deno's Node compatibility, warns on stderr that Deno is not officially supported (`EXTKIT_NO_RUNTIME_WARNING=1` silences it), and hands over to Bun like the Node case. Not tested on a real Deno release. |
| Node only, no Bun | Exits with code `127` and install instructions for Bun. No stack trace. |
| Your own extension's code | Unaffected. Extensions you build run in browsers; the runtime only matters for the build tool. |

CI recipe for Node-based pipelines:

```yaml
- uses: oven-sh/setup-bun@v2
  with:
    bun-version: "1.5.0"
- run: bun install
- run: bunx extkitjs build --browser chrome
```

`npx extkitjs ...` also works once Bun is on the runner.

## Why not a full Node runtime?

The Bun dependency is not incidental; it is where the speed and the one-dependency footprint come from. A measured inventory of `src/` (Dec 2026):

| Bun API | Call sites | Node replacement |
| :--- | ---: | :--- |
| `Bun.file` / `Bun.write` | 180 | `node:fs` (mechanical) |
| `Bun.Glob` | 37 | a glob dependency |
| `Bun.build` | 30 | **esbuild or Rolldown (new dependency, different plugin and output semantics)** |
| `Bun.resolveSync` | 26 | `import.meta.resolve` / a resolver |
| `Bun.serve` + WebSocket | 6 | `http` + a WebSocket dependency |
| `Bun.Transpiler` | 6 | `oxc-parser` / esbuild |
| `Bun.Image` | 6 | **`sharp` (native dependency)** |
| `Bun.JSONC` / `TOML` / `YAML` | 11 | three parser dependencies |
| `Bun.hash`, `CryptoHasher`, `deflateSync`, `Archive` | 18 | `node:crypto`, `node:zlib`, an archive dependency |

That is about 330 call sites in 39 files, and it would add roughly eight runtime dependencies (bundler, image, glob, three parsers, archive, WebSocket), against today's one. Builds would also stop being byte-for-byte comparable with Bun builds.

## Revisit when

- Users report that "install Bun" is the main reason they do not adopt ExtKitJS, **and**
- The launcher above proves insufficient for their CI.

If that happens the least invasive route is: introduce a small `runtime/` adapter for file, glob, hash and spawn calls first (mechanical, Bun behavior unchanged), then a pluggable bundler interface with the existing `bundler: "vite"` path as the Node-capable implementation. Do not start by rewriting `build.ts`.
