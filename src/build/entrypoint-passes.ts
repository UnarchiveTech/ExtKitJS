// Entrypoint discovery for a build, including the optional `folders.scripts` / `folders.pages` extras
// and the per-session cache. Split out of build.ts.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BuildSessionCache } from "./index";
import { discoverEntrypoints } from "./entrypoints";
import type { DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";

export async function collectEntrypoints(
  config: Pick<ResolvedExtkitConfig, "entrypointsDir" | "rootDir" | "folders">,
  cache: BuildSessionCache | undefined,
): Promise<DiscoveredEntrypoint[]> {
  let entrypoints = cache?.entrypointsByDir?.get(config.entrypointsDir);
  if (!entrypoints) {
    entrypoints = [...(await discoverEntrypoints(config.entrypointsDir))];
    const seenKeys = new Set(entrypoints.map((e) => `${e.kind}:${e.name}`));
    if (config.folders?.scripts) {
      const scriptsDir = resolve(config.rootDir, config.folders.scripts);
      if (existsSync(scriptsDir)) {
        for await (const rel of new Bun.Glob("*.{ts,tsx,js,jsx,mts,mjs}").scan({ cwd: scriptsDir, onlyFiles: true })) {
          const stem = rel.replace(/\.[^.]+$/, "");
          if (seenKeys.has(`unlisted:${stem}`)) continue;
          seenKeys.add(`unlisted:${stem}`);
          entrypoints.push({ kind: "unlisted", name: stem, inputPath: join(scriptsDir, rel), isHtml: false });
        }
      }
    }
    if (config.folders?.pages) {
      const pagesDir = resolve(config.rootDir, config.folders.pages);
      if (existsSync(pagesDir)) {
        for await (const rel of new Bun.Glob("*.{html,htm}").scan({ cwd: pagesDir, onlyFiles: true })) {
          const stem = rel.replace(/\.[^.]+$/, "");
          if (seenKeys.has(`unlisted:${stem}`)) continue;
          seenKeys.add(`unlisted:${stem}`);
          entrypoints.push({ kind: "unlisted", name: stem, inputPath: join(pagesDir, rel), isHtml: true });
        }
      }
    }
    cache?.entrypointsByDir?.set(config.entrypointsDir, entrypoints);
  }
  return entrypoints;
}

export interface EntrypointGroups {
  bgEntries: DiscoveredEntrypoint[];
  unlistedJsEntries: DiscoveredEntrypoint[];
  /** Entrypoints that have their own HTML file. */
  htmlEntries: DiscoveredEntrypoint[];
  /** UI entrypoints written as a bare script or component, which get a generated page. */
  zeroHtmlEntries: DiscoveredEntrypoint[];
  contentEntries: DiscoveredEntrypoint[];
  dnrEntries: DiscoveredEntrypoint[];
}

const UI_KINDS = new Set(["popup", "options", "sidepanel", "newtab", "devtools", "sandbox", "offscreen"]);

/** Sorts entrypoints into the groups the build passes work on. Order inside a group is preserved. */
export function groupEntrypoints(entrypoints: DiscoveredEntrypoint[]): EntrypointGroups {
  const groups: EntrypointGroups = {
    bgEntries: [],
    unlistedJsEntries: [],
    htmlEntries: [],
    zeroHtmlEntries: [],
    contentEntries: [],
    dnrEntries: [],
  };
  for (const e of entrypoints) {
    if (e.kind === "background") groups.bgEntries.push(e);
    else if (e.kind === "content") groups.contentEntries.push(e);
    else if (e.kind === "dnr") groups.dnrEntries.push(e);
    else if (e.kind === "unlisted" && !e.isHtml) groups.unlistedJsEntries.push(e);
    else if (e.isHtml) groups.htmlEntries.push(e);
    else if (UI_KINDS.has(e.kind)) groups.zeroHtmlEntries.push(e);
  }
  return groups;
}
