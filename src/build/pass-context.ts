// Shared types for the build passes. Split out of build.ts.
import type { BunPlugin } from "bun";
import type { BuiltContentOutput, ManifestBuildInputs } from "./manifest";
import type { OutputInputs } from "./size";
import type { BuildPluginPassReport, DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";

/**
 * What the passes produce. One object per build; passes run concurrently and add to it.
 * The array and object fields are shared by reference, so they may be destructured.
 */
export interface BuildPassState {
  emittedOutputs: string[];
  htmlFiles: ManifestBuildInputs["htmlFiles"];
  unlistedHtmlFiles: string[];
  unlistedJsFiles: string[];
  pluginReport: BuildPluginPassReport[];
  passTimings: Record<string, number>;
  skippedPasses: string[];
  /** Passes an earlier build had cached whose inputs include a changed file: known to be affected by this change. */
  affectedPasses: string[];
  backgroundFile: string | undefined;
  /** Whether the background is an ES module (manifest "type": "module"). False when it was built as a classic script. */
  backgroundModule: boolean;
  /** "classic" or "module (why)": how the background was built, for the build log. */
  backgroundNote: string | undefined;
  hasWasm: boolean;
  contentOutputs: BuiltContentOutput[];
  /** What went into each content script file, for the size advice. */
  contentSizes: OutputInputs[];
  /** The same for the background script and for the extension pages. */
  backgroundSizes: OutputInputs[];
  pageSizes: OutputInputs[];
}

export function createBuildPassState(): BuildPassState {
  return {
    emittedOutputs: [],
    htmlFiles: {},
    unlistedHtmlFiles: [],
    unlistedJsFiles: [],
    pluginReport: [],
    passTimings: {},
    skippedPasses: [],
    affectedPasses: [],
    backgroundFile: undefined,
    backgroundModule: true,
    backgroundNote: undefined,
    hasWasm: false,
    contentOutputs: [],
    contentSizes: [],
    backgroundSizes: [],
    pageSizes: [],
  };
}

/** Cached result of an earlier pass, restored when none of its inputs changed. */
export type RestoredPass = import("./index").CachedPassRecord;

/** What every pass needs, fixed for the duration of one build. */
export interface BuildPassContext {
  /** Config with `outDir` pointing at the staging directory. */
  config: ResolvedExtkitConfig;
  state: BuildPassState;
  entrypoints: DiscoveredEntrypoint[];
  envObj: Record<string, unknown>;
  envDefine: Record<string, string>;
  /** Directory entrypoint paths are made relative to. */
  buildRootDir: string;
  /** `null` when the pass must run; otherwise the cached record (its files are already restored). */
  tryRestorePass: (passKey: string) => Promise<RestoredPass | null>;
  passCache: Map<string, RestoredPass> | undefined;
}

export type PassPlugins = BunPlugin[];
