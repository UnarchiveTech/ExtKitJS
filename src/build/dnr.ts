// Compiles typed declarativeNetRequest rulesets (`*.dnr.ts`) into static JSON. Split out of build.ts.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { DiscoveredEntrypoint } from "../types";

export interface DnrRuleResource {
  id: string;
  enabled: boolean;
  path: string;
}

/**
 * Imports each `*.dnr.ts` entrypoint (default export or named `rules`) and writes `rules/<name>.json`
 * under `outDir`. Returns the written files and the manifest `rule_resources` entries.
 */
export async function compileDnrRulesets(
  entries: DiscoveredEntrypoint[],
  outDir: string,
): Promise<{ outputs: string[]; resources: DnrRuleResource[] }> {
  const outputs: string[] = [];
  const resources: DnrRuleResource[] = [];
  await mkdir(join(outDir, "rules"), { recursive: true });
  for (const entry of entries) {
    const mod = await import(`${entry.inputPath}?t=${Date.now()}`);
    const rules = mod.default ?? mod.rules ?? [];
    const relPath = `rules/${entry.name}.json`;
    const absPath = join(outDir, relPath);
    await Bun.write(absPath, JSON.stringify(rules, null, 2) + "\n");
    outputs.push(absPath);
    resources.push({ id: entry.name, enabled: true, path: relPath });
  }
  return { outputs, resources };
}
