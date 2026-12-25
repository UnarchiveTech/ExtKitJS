// Where a migrated project's build output goes: keep the old tool's folder, or move to ExtKit's own (`dist`).
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { DEFAULT_OUT_ROOT } from "../build/out-dir";

export type OutputDirChoice = "keep" | "switch";

/** The folder each tool builds into. Anything not listed builds into `dist`. */
const SOURCE_OUTPUT_DIR: Record<string, string> = { wxt: ".output", plasmo: "build" };

export function sourceOutputDir(framework: string): string {
  return SOURCE_OUTPUT_DIR[framework] ?? "dist";
}

/**
 * Whether to ask where a migrated project builds. A hidden old folder (WXT's `.output`) is not shown in Finder or in a
 * browser's "Load unpacked" dialog, so the project moves to ExtKit's visible folder without asking. A visible one the
 * project already uses (Plasmo's `build`) is the project's choice, and so is nothing at all when it is ExtKit's own.
 */
export function shouldAskOutputDir(framework: string): boolean {
  const old = sourceOutputDir(framework);
  return !old.startsWith(".") && old !== DEFAULT_OUT_ROOT;
}

/** Asks in a terminal; pressing Enter keeps the folder the project already builds into. */
export async function askOutputDirChoice(oldDir: string): Promise<OutputDirChoice> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (
      await rl.question(
        `Your builds went to ${oldDir}/. ExtKit builds into ${DEFAULT_OUT_ROOT}/.\nKeep ${oldDir}/ so your scripts and CI keep working, or switch to ${DEFAULT_OUT_ROOT}/? [K]eep / [s]witch: `,
      )
    )
      .trim()
      .toLowerCase();
    return answer === "s" || answer === "switch" ? "switch" : "keep";
  } finally {
    rl.close();
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BROWSER_FOLDER = "(?:chrome|firefox|edge|opera|safari)-mv\\d";

export interface OutputDirResult {
  changedFiles: string[];
  manualSteps: string[];
  warnings: string[];
}

/**
 * Applies the choice after a migration. "keep" writes `outDir` into extkit.config; "switch" rewrites
 * `<old>/<browser>-mvN` paths in package.json scripts (WXT's own migration already did that) and reports
 * the other files that still name the old folder.
 */
export async function applyOutputDirChoice(
  rootDir: string,
  framework: string,
  choice: OutputDirChoice,
  dryRun: boolean,
): Promise<OutputDirResult> {
  const oldDir = sourceOutputDir(framework);
  const out: OutputDirResult = { changedFiles: [], manualSteps: [], warnings: [] };
  const verb = dryRun ? "Would" : "Did";

  if (choice === "keep") {
    const outDir = `${oldDir}/{{browser}}-mv{{manifestVersion}}`;
    const configPath = ["extkit.config.ts", "extkit.config.mts", "extkit.config.js", "extkit.config.mjs"].map((f) => join(rootDir, f)).find((p) => existsSync(p));
    const text = configPath ? await readFile(configPath, "utf8") : undefined;
    if (configPath && text !== undefined && /\boutDir(Template)?\s*:/.test(text)) {
      out.manualSteps.push(`${configPath} already sets its own output folder; left as it is.`);
    } else if (configPath && text !== undefined) {
      const next = text.replace(/(export default\s+(?:defineConfig\(\s*)?\{)/, `$1\n  outDir: ${JSON.stringify(outDir)},`);
      if (next === text) {
        out.manualSteps.push(`Add outDir: ${JSON.stringify(outDir)} to extkit.config to keep building into ${oldDir}/.`);
      } else {
        if (!dryRun) await writeFile(configPath, next, "utf8");
        out.changedFiles.push(configPath);
        out.manualSteps.push(`${verb === "Did" ? "Set" : "Would set"} outDir: ${JSON.stringify(outDir)}, so builds keep going to ${oldDir}/.`);
      }
    } else {
      out.manualSteps.push(`Add outDir: ${JSON.stringify(outDir)} to extkit.config to keep building into ${oldDir}/.`);
    }
    return out;
  }

  // switch
  const ref = new RegExp(`(?<![\\w./-])${escapeRe(oldDir)}/(${BROWSER_FOLDER})(?:-(?:prod|dev))?`, "g");
  const pkgPath = join(rootDir, "package.json");
  if (framework !== "wxt" && existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      let changed = false;
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        if (typeof cmd !== "string") continue;
        const next = cmd.replace(ref, `${DEFAULT_OUT_ROOT}/$1`);
        if (next !== cmd) {
          pkg.scripts![name] = next;
          changed = true;
        }
      }
      if (changed) {
        if (!dryRun) await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
        out.changedFiles.push(pkgPath);
        out.manualSteps.push(`${verb === "Did" ? "Pointed" : "Would point"} package.json scripts at ${DEFAULT_OUT_ROOT}/ instead of ${oldDir}/.`);
      }
    } catch { /* an unreadable package.json is reported by the migration itself */ }
  }
  const gitignore = join(rootDir, ".gitignore");
  if (existsSync(gitignore)) {
    const text = await readFile(gitignore, "utf8");
    if (!text.split(/\r?\n/).some((l) => new RegExp(`^/?${escapeRe(DEFAULT_OUT_ROOT)}/?(\\*\\*?)?$`).test(l.trim()))) {
      if (!dryRun) await writeFile(gitignore, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${DEFAULT_OUT_ROOT}/\n`, "utf8");
      out.changedFiles.push(gitignore);
    }
  }
  // CI workflows, helper scripts and tests that name the old folder are rewritten the same way; what is left (docs, a
  // README) is listed with its line numbers for you to read.
  const hidden = oldDir.startsWith(".");
  // A hidden folder may follow a path (`./.output/`, `../../.output/`, `packages/app/.output/`); only a word character or a dash before it means a different name.
  const oldRef = new RegExp(`(?<![\\w-])${escapeRe(oldDir)}/`, "g");
  const rewritten: string[] = [];
  for (const pattern of [
    ".github/workflows/*.{yml,yaml}",
    "scripts/**/*.{ts,js,mjs,cjs,sh}",
    "{test,tests,__tests__,e2e}/**/*.{ts,tsx,js,mjs}",
    "src/**/*.{test,spec}.{ts,tsx,js}",
  ]) {
    for await (const rel of new Bun.Glob(pattern).scan({ cwd: rootDir, onlyFiles: true, dot: true })) {
      if (rel.includes("node_modules")) continue;
      const full = join(rootDir, rel);
      const text = await readFile(full, "utf8");
      // A hidden folder (.output) is only ever the build folder; a plain one (build) is rewritten only where a browser folder follows.
      const next = hidden ? text.replace(oldRef, `${DEFAULT_OUT_ROOT}/`) : text.replace(ref, `${DEFAULT_OUT_ROOT}/$1`);
      if (next === text) continue;
      if (!dryRun) await writeFile(full, next, "utf8");
      out.changedFiles.push(full);
      rewritten.push(rel.replaceAll("\\", "/"));
    }
  }
  if (rewritten.length > 0) {
    out.manualSteps.push(`${verb === "Did" ? "Pointed" : "Would point"} ${rewritten.length} file(s) at ${DEFAULT_OUT_ROOT}/ instead of ${oldDir}/: ${rewritten.slice(0, 6).join(", ")}${rewritten.length > 6 ? ", ..." : ""}.`);
  }
  const leftovers: string[] = [];
  for (const pattern of [".github/workflows/*.{yml,yaml}", "*.md", "docs/**/*.md"]) {
    for await (const rel of new Bun.Glob(pattern).scan({ cwd: rootDir, onlyFiles: true, dot: true })) {
      if (rel.includes("node_modules")) continue;
      const lines = (await readFile(join(rootDir, rel), "utf8")).split(/\r?\n/);
      lines.forEach((line, i) => {
        if (new RegExp(`(?<![\\w./-])${escapeRe(oldDir)}/`).test(line)) leftovers.push(`${rel.replaceAll("\\", "/")}:${i + 1}`);
      });
    }
  }
  if (leftovers.length > 0) out.warnings.push(`These still name ${oldDir}/ (ExtKit now builds into ${DEFAULT_OUT_ROOT}/): ${leftovers.join(", ")}`);
  return out;
}
