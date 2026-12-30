# Design: a build context for `buildExtension`

Status: proposal, nothing implemented yet. Written against `src/build/index.ts` at `7674616`.

## Problem

`buildExtension` is about 1,100 lines. Most of it is six `async` closures (the build "passes") that share
state through the enclosing function scope. That is why they cannot be moved to their own files with a
cut-and-paste: each one reads a different subset of about 20 outer variables and writes to several shared
accumulators.

Measured from the code (outer variables each pass touches):

| Pass | Lines | Reads | Writes to shared state |
| --- | --- | --- | --- |
| `tryRestorePass` | 17 | `config`, `finalOutDir`, `passCache`, `changedAbsList`, `canUsePassCache` | `emittedOutputs`, `hasWasm`, `skippedPasses`, `passTimings` |
| `runBgPass` | 76 | `bgEntries`, `bgFormat`, `bgPlugins`, `buildRootDir`, `envDefine`, `envObj`, `config`, `entrypoints` | `backgroundFile`, `emittedOutputs`, `hasWasm`, `pluginReport`, `passTimings`, `passCache` |
| `runHtmlPass` | 161 | `htmlEntries`, `clientPlugins`, `isWxtCompat`, `crossBrowserKey`, `cache`, `finalOutDir`, `envDefine`, `config` | `htmlFiles`, `unlistedHtmlFiles`, `emittedOutputs`, `hasWasm`, `pluginReport`, `passTimings`, `passCache` |
| `runContentPass` | 125 | `basePluginsNoAssets`, `mainWorldClientPlugins`, `envDefine`, `envObj`, `config` | `emittedOutputs`, `hasWasm`, `pluginReport`, `passTimings`, `passCache` |
| `runBatchedClassicContent` | 82 | `batchableIsolated`, `basePluginsNoAssets`, `envDefine`, `envObj`, `config` | `emittedOutputs`, `hasWasm`, `pluginReport`, `passTimings` |
| `runUnlistedPass` | 33 | `clientPlugins`, `envDefine`, `envObj`, `config` | `unlistedJsFiles`, `emittedOutputs`, `hasWasm` |
| `runZeroHtmlPass` | 105 | `zeroHtmlEntries`, `clientPlugins`, `envDefine`, `config` | `htmlFiles`, `emittedOutputs`, `hasWasm` |

The passes all run concurrently (`Promise.all`), and every one of them pushes into the same
`emittedOutputs` array.

## Goals and non-goals

Goals
- Each pass lives in its own module with an explicit signature, so it can be read and tested alone.
- No change to what a build produces. The characterization tests in `test/build-characterization.test.ts`
  are the contract.
- Each step lands as its own commit with the full suite green.

Non-goals
- No new features, no option changes, no change to the public API (`buildExtension`, `buildTargets`).
- Not touching the Vite fallback path (`buildWithViteFallback`) beyond handing it the same context.
- No rewrite of the plugin set construction. It moves, it does not change.

## Proposed shape

Split the shared scope into three things with different lifetimes.

```ts
/** Read-only for the whole build. Built once, after config and discovery. */
interface BuildContext {
  readonly options: BuildOptions;
  readonly config: ResolvedExtkitConfig;      // outDir points at the staging dir
  readonly finalOutDir: string;
  readonly entrypoints: DiscoveredEntrypoint[];
  readonly groups: {                          // today's bgEntries, htmlEntries, ...
    background: DiscoveredEntrypoint[];
    html: DiscoveredEntrypoint[];
    zeroHtml: DiscoveredEntrypoint[];
    content: DiscoveredEntrypoint[];
    unlistedJs: DiscoveredEntrypoint[];
    dnr: DiscoveredEntrypoint[];
  };
  readonly plugins: {                         // today's bgPlugins, basePlugins, clientPlugins, ...
    background: BunPlugin[];
    base: BunPlugin[];
    client: BunPlugin[];
    mainWorldClient: BunPlugin[];
  };
  readonly define: { envObj: Record<string, unknown>; envDefine: Record<string, string> };
  readonly bgFormat: "iife" | "esm";
  readonly buildRootDir: string;
  readonly isWxtCompat: boolean;
  readonly passCache: PassCache;              // wraps passCache + changedAbsList + canUsePassCache
}

/** Mutable results, owned by the orchestrator. Passes never see it directly. */
interface BuildState {
  emittedOutputs: string[];
  htmlFiles: Partial<Record<UiKind, string>>;
  unlistedHtmlFiles: string[];
  unlistedJsFiles: string[];
  backgroundFile?: string;
  contentOutputs: BuiltContentOutput[];
  hasWasm: boolean;
  pluginReport: BuildPluginPassReport[];
  passTimings: Record<string, number>;
  skippedPasses: string[];
}

/** What one pass hands back. The orchestrator merges these. */
interface PassResult {
  outputs: string[];
  hasWasm?: boolean;
  backgroundFile?: string;
  htmlFiles?: Partial<Record<UiKind, string>>;
  unlistedHtmlFiles?: string[];
  unlistedJsFiles?: string[];
  content?: BuiltContentOutput[];
  report?: BuildPluginPassReport[];
  timings?: Record<string, number>;
}

type Pass = (ctx: BuildContext) => Promise<PassResult>;
```

Why return values instead of letting passes write into `BuildState`:
- The passes run concurrently. Today they interleave `emittedOutputs.push(...)`, so the order of
  `BuildResult.outputs` depends on which pass finishes first. With return values the orchestrator merges in a
  fixed order, which makes `outputs` deterministic. This is a (small, good) behaviour change, so it gets its
  own commit and a note in the changelog; see step 7.
- A pass that cannot mutate shared state can be unit-tested with a fake context and one assertion on its result.

`PassCache` hides `passCache`, `changedAbsList`, `canUsePassCache` and `tryRestorePass` behind two calls:
`restore(passKey): CachedPassRecord | null` (copies cached files into the staging dir and returns what to
merge) and `store(passKey, record)`. Both are already how the passes use it.

## Where the code goes

```
src/build/index.ts            buildExtension orchestrator + buildTargets (target: under 400 lines)
src/build/context.ts    createBuildContext(): config, discovery, plugin sets, defines
src/build/passes/background.ts
src/build/passes/html.ts
src/build/passes/content.ts          runContentPass + runBatchedClassicContent + the batching decision
src/build/passes/unlisted.ts
src/build/passes/zero-html.ts
src/build/passes/worker-and-script.ts   today's inline "Pass 3B/3C"
src/build/passes/dnr.ts              today's inline "Pass 4"
src/build/pass-cache.ts
```

The existing `build-css.ts`, `build-post.ts`, `build-env.ts`, `build-entrypoints.ts`, `dev-snippets.ts`,
`out-dir.ts`, `case-mismatch.ts` move into `src/build/` in the same final step (re-exports from `build.ts`
stay, so imports elsewhere do not change).

## Migration plan

Every step: typecheck, lint, `bun run coverage`, template e2e, and the Chrome e2e all green before the commit.

0. **Close test gaps first** (no source change). The characterization tests do not yet exercise:
   content batching (two or more classic content scripts), `?worker` and `?script` imports, DNR rulesets,
   the pass cache (`changedFiles` rebuild restoring a skipped pass and listing it in `skippedPasses`),
   `hasWasm` and WASM output, MV2 background IIFE, and the Vite fallback. Each gets a test that pins current
   output. Mutation-check them the way the first batch was checked.
1. **Introduce `BuildContext` and `createBuildContext`** and make `buildExtension` build one, but keep every
   pass as a closure that reads from `ctx`. Pure plumbing; the diff should be mostly renames.
2. **Extract `PassCache`.** Replace `tryRestorePass` and the scattered `passCache.set` calls.
3. **Extract the simple passes** one per commit: unlisted, zero-html, then batched classic content.
   They still push into the shared arrays through a small adapter, so output order is unchanged.
4. **Extract background, then content, then html.** HTML is last because it is the most coupled: it owns
   the cross-browser HTML cache (`crossBrowserKey`) and the `Multiple files share the same output path`
   retry.
5. **Extract worker/script and DNR passes** (currently inline, after the parallel block).
6. **Switch to `PassResult` merging.** Replace the adapter with returned values. Compare
   `BuildResult.outputs` before and after on the fixtures; the sets must match.
7. **Make `outputs` order deterministic** (sorted or fixed pass order) if step 6 shows it varies. Separate
   commit, called out in the changelog.
8. **Move the helper modules into `src/build/`.**

## Risks and how each is covered

| Risk | Mitigation |
| --- | --- |
| A pass relies on a variable that `config = { ...config, outDir }` reassigns mid-build (`config` is a `let`) | The context holds the staged config; the final-dir swap is the orchestrator's job, after the passes. Step 1 makes the single reassignment explicit. |
| Concurrent passes depend on interleaving of `emittedOutputs` | Steps 3 to 5 keep the shared array. Only step 6 changes it, and only after comparing output sets. |
| Pass cache semantics drift (it decides what is skipped in `extkit dev`) | Step 0 adds tests for cache hits and misses before anything moves; `test/dev-server.test.ts` already covers incremental rebuilds. |
| `import type` cycles (`build.ts` and the pass modules both need `BuildSessionCache`, `BuildOptions`) | Move the shared types to `src/build/types.ts` in step 1. |
| Behaviour hidden in the closures' use of `emittedOutputs` order (manifest content script lists, `BuildResult.outputs`) | Checked in the code: `generateManifest` takes `backgroundFile`, `htmlFiles`, `unlistedHtmlFiles`, `unlistedJsFiles`, `contentOutputs` and `dnrRuleResources` explicitly, never `emittedOutputs`. Step 6 still diffs manifests across the fixtures and the templates. |
| Public API drift | `src/index.ts` exports are checked by `tsc` against `test/` and the e2e templates, which import from the packed tarball. |

## Open questions for the maintainer

1. Is a deterministic order for `BuildResult.outputs` (step 7) acceptable as a visible change, or must the
   order stay as it is today? Inside this repository the only order-sensitive reader is the CLI's file listing (`src/cli.ts`, which prints `result.outputs` in order); `src/quality/parity.ts` and the tests only filter or map it. External tooling might depend on it too.
2. Should `src/build/` become a directory now (clearer, one rename step), or should the new modules stay flat
   next to `build.ts` like every other file in `src/`? The proposal uses a directory only for the new code.
3. Is it worth adding a per-pass timing line to `extkit build --debug`? The data already exists in
   `stageTimings.passes`; the split makes it trivial. Not required for the refactor.

## Definition of done

- `buildExtension` is an orchestrator of roughly 300 lines: load config, build context, run passes, merge
  results, post-process, swap, return.
- No pass module imports another pass module.
- Characterization tests pass unchanged. New tests from step 0 pass unchanged.
- Coverage floor does not drop. Template e2e and Chrome e2e pass.
