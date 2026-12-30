// Compiles typed declarativeNetRequest rulesets (`*.dnr.ts`) into static JSON. Split out of build.ts.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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
    const mod = await importFresh(entry.inputPath);
    const rules = mod.default ?? mod.rules ?? [];
    const relPath = `rules/${entry.name}.json`;
    const absPath = join(outDir, relPath);
    await Bun.write(absPath, JSON.stringify(rules, null, 2) + "\n");
    outputs.push(absPath);
    resources.push({ id: entry.name, enabled: true, path: relPath });
  }
  return { outputs, resources };
}

/**
 * Loads a ruleset file with the files it imports as they are now. `import(path?t=...)` refreshes only the file itself:
 * a helper it imports stays cached, so a dev rebuild would keep the old rules. The file is bundled to a temporary
 * module first, which has no imports left to cache.
 */
async function importFresh(path: string): Promise<Record<string, unknown>> {
  const built = await Bun.build({ entrypoints: [path], target: "bun", format: "esm" });
  if (!built.success || !built.outputs[0]) return import(`${path}?t=${Date.now()}`);
  const dir = await mkdtemp(join(tmpdir(), "extkit-dnr-"));
  try {
    const file = join(dir, "rules.mjs");
    await Bun.write(file, await built.outputs[0].text());
    return await import(`${file}?t=${Date.now()}`);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
