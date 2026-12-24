import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../../package.json";

export interface PackageMigrationAction {
  kind: "transform";
  from: string;
  to: string;
  description: string;
}

/**
 * Makes a migrated project runnable: its scripts call `extkit`, so `extkitjs` has to be installed.
 * Existing entries (in either dependency table) are left alone. Other tools' packages (wxt, plasmo, vite, ...) stay,
 * because the project may still import from them; removing them is the author's call after the build passes.
 */
export async function ensureExtkitDependency(
  rootDir: string,
  dryRun: boolean,
): Promise<PackageMigrationAction | undefined> {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  let json: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    json = JSON.parse(await readFile(pkgPath, "utf8"));
  } catch {
    return undefined;
  }
  if (json.dependencies?.["extkitjs"] || json.devDependencies?.["extkitjs"]) return undefined;
  if (!dryRun) {
    json.devDependencies = { ...json.devDependencies, extkitjs: `^${pkg.version}` };
    json.devDependencies = Object.fromEntries(
      Object.entries(json.devDependencies).sort(([a], [b]) => a.localeCompare(b)),
    );
    await writeFile(pkgPath, JSON.stringify(json, null, 2) + "\n", "utf8");
  }
  return {
    kind: "transform",
    from: pkgPath,
    to: pkgPath,
    description: "Add extkitjs to devDependencies (the migrated scripts call `extkit`)",
  };
}

/** What compiling Solid's JSX needs; the projects this migrates from got it from their own Vite plugin. */
const SOLID_TOOLCHAIN: Record<string, string> = {
  "@babel/core": "^7.29.0",
  "@babel/preset-typescript": "^7.29.0",
  "babel-preset-solid": "^1.9.0",
};

/**
 * A Solid project built by `vite-plugin-solid` (or WXT's Solid module) has no Babel packages of its own, and extkit
 * compiles Solid with `babel-preset-solid`. Adds the ones that are missing (TypeScript's preset only when the project
 * uses TypeScript). extkit then finds them, so no config change is needed.
 */
export async function ensureSolidToolchain(
  rootDir: string,
  dryRun: boolean,
): Promise<PackageMigrationAction | undefined> {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  let json: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    json = JSON.parse(await readFile(pkgPath, "utf8"));
  } catch {
    return undefined;
  }
  const has = (name: string) => Boolean(json.dependencies?.[name] || json.devDependencies?.[name]);
  if (!has("solid-js")) return undefined;
  const wanted = Object.keys(SOLID_TOOLCHAIN).filter((n) => n !== "@babel/preset-typescript" || has("typescript"));
  const missing = wanted.filter((n) => !has(n));
  if (missing.length === 0) return undefined;
  if (!dryRun) {
    json.devDependencies = { ...json.devDependencies };
    for (const name of missing) json.devDependencies[name] = SOLID_TOOLCHAIN[name]!;
    json.devDependencies = Object.fromEntries(
      Object.entries(json.devDependencies).sort(([a], [b]) => a.localeCompare(b)),
    );
    await writeFile(pkgPath, JSON.stringify(json, null, 2) + "\n", "utf8");
  }
  return {
    kind: "transform",
    from: pkgPath,
    to: pkgPath,
    description: `Add ${missing.join(", ")} to devDependencies (extkit compiles Solid JSX with babel-preset-solid)`,
  };
}

/** Rewrites `plasmo dev|build|package` in package.json scripts to their extkit equivalents. */
export async function rewritePlasmoScripts(
  rootDir: string,
  dryRun: boolean,
): Promise<PackageMigrationAction | undefined> {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  let json: { scripts?: Record<string, string> };
  try {
    json = JSON.parse(await readFile(pkgPath, "utf8"));
  } catch {
    return undefined;
  }
  if (!json.scripts) return undefined;
  let changed = false;
  for (const [name, cmd] of Object.entries(json.scripts)) {
    if (typeof cmd !== "string") continue;
    const next = cmd
      .replace(/\bplasmo\s+package\b/g, "extkit pack")
      .replace(/\bplasmo\s+build\b/g, "extkit build")
      .replace(/\bplasmo\s+dev\b/g, "extkit dev");
    if (next !== cmd) {
      json.scripts[name] = next;
      changed = true;
    }
  }
  if (!changed) return undefined;
  if (!dryRun) await writeFile(pkgPath, JSON.stringify(json, null, 2) + "\n", "utf8");
  return {
    kind: "transform",
    from: pkgPath,
    to: pkgPath,
    description: "Update package.json scripts from plasmo to extkit",
  };
}

/**
 * Points an Extension.js / manifest-only project's scripts at `extkit`: `extension dev|build|start|preview` calls are
 * rewritten, and `dev` / `build` are added when the project has none (the Extension.js starters ship without scripts
 * because the `extension` CLI is run directly). Scripts that already call `extkit` are left alone.
 */
export async function ensureExtkitScripts(
  rootDir: string,
  dryRun: boolean,
): Promise<PackageMigrationAction | undefined> {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  let json: { scripts?: Record<string, string> };
  try {
    json = JSON.parse(await readFile(pkgPath, "utf8"));
  } catch {
    return undefined;
  }
  const scripts: Record<string, string> = { ...json.scripts };
  let changed = false;
  for (const [name, cmd] of Object.entries(scripts)) {
    if (typeof cmd !== "string") continue;
    const next = cmd.replace(/(?<![\w./-])extension\s+(dev|build|start|preview)\b/g, "extkit $1");
    if (next !== cmd) {
      scripts[name] = next;
      changed = true;
    }
  }
  if (!scripts["dev"]) {
    scripts["dev"] = "extkit dev";
    changed = true;
  }
  if (!scripts["build"]) {
    scripts["build"] = "extkit build";
    changed = true;
  }
  if (!changed) return undefined;
  if (!dryRun) await writeFile(pkgPath, JSON.stringify({ ...json, scripts }, null, 2) + "\n", "utf8");
  return {
    kind: "transform",
    from: pkgPath,
    to: pkgPath,
    description: "Point package.json scripts at extkit (dev, build)",
  };
}
