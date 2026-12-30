// Offers to switch a migrated project's type check from `tsc --noEmit` to Bun's own `bun check`: the same errors, much faster.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

/** `tsc --noEmit`, with or without `bunx`/`npx`/`bun run`, when that is all the segment says. */
const TSC_ONLY = /^(\s*)(?:(?:bunx|npx|pnpm exec|yarn)\s+)?tsc(?:\s+(?:--noEmit|-noEmit))+(\s*)$/;

/** Rewrites the `tsc --noEmit` parts of one script command; returns it unchanged when there are none. */
export function bunCheckCommand(command: string): string {
  return command
    .split(/(&&|;|\|\|)/)
    .map((part) => part.replace(TSC_ONLY, "$1bun check$2"))
    .join("");
}

/** Names of the package.json scripts that run `tsc --noEmit` and would change. */
export function tscScripts(scripts: Record<string, unknown> | undefined): string[] {
  return Object.entries(scripts ?? {})
    .filter(([, v]) => typeof v === "string" && bunCheckCommand(v) !== v)
    .map(([k]) => k);
}

export async function projectTscScripts(rootDir: string): Promise<string[]> {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return [];
  try {
    return tscScripts((JSON.parse(await readFile(pkgPath, "utf8")) as { scripts?: Record<string, unknown> }).scripts);
  } catch {
    return [];
  }
}

export async function askBunCheckChoice(names: string[]): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (
      await rl.question(
        `Your ${names.map((n) => `"${n}"`).join(", ")} script${names.length > 1 ? "s run" : " runs"} tsc. "bun check" is Bun's own type checker: the same errors, much faster.\nSwitch to bun check? [Y]es / [n]o: `,
      )
    )
      .trim()
      .toLowerCase();
    return answer !== "n" && answer !== "no";
  } finally {
    rl.close();
  }
}

export interface TypecheckResult {
  changedFiles: string[];
  manualSteps: string[];
}

/** Rewrites the `tsc --noEmit` scripts to `bun check` when `apply` is set; otherwise only says that it could. */
export async function applyBunCheckChoice(rootDir: string, apply: boolean, dryRun: boolean): Promise<TypecheckResult> {
  const out: TypecheckResult = { changedFiles: [], manualSteps: [] };
  const names = await projectTscScripts(rootDir);
  if (names.length === 0) return out;
  const list = names.map((n) => `"${n}"`).join(", ");
  if (!apply) {
    out.manualSteps.push(`Optional: change ${list} in package.json from "tsc --noEmit" to "bun check" (Bun's own type checker, the same errors, much faster). Run migrate with --bun-check to do it.`);
    return out;
  }
  const pkgPath = join(rootDir, "package.json");
  const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { scripts: Record<string, string> };
  for (const n of names) pkg.scripts[n] = bunCheckCommand(pkg.scripts[n]!);
  if (!dryRun) await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  out.changedFiles.push(pkgPath);
  out.manualSteps.push(`${dryRun ? "Would switch" : "Switched"} ${list} from "tsc --noEmit" to "bun check".`);
  return out;
}
