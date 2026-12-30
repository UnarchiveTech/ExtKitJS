import { existsSync } from "node:fs";
import { readDirSorted } from "../util/sorted-fs";
import { cp, mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type { ExtensionJsMigrationAction } from "./extensionjs-migrate";

type Json = Record<string, unknown>;

const SKIP_DIRS = new Set(["node_modules", "dist", ".parcel-cache", ".git", ".extkit"]);

/** Lists files under `dir`, skipping dependencies, build output and dot folders. */
export function listFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readDirSorted(dir)) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listFiles(abs, out);
    else out.push(abs);
  }
  return out;
}

/** Every string in a manifest value (paths among them). */
export function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

/**
 * Bundlers that build straight from a manifest (Parcel, rollup-plugin-chrome-extension) copy `_locales` and the files
 * `web_accessible_resources` globs (and declarative_net_request rule files) match, from the manifest's folder.
 * ExtKitJS serves static files from `public/`, so copy them there, keeping their path. Sources that entrypoints are
 * built from are not assets, even when a catch-all glob matches them.
 */
export async function copyManifestStaticAssets(options: {
  manifest: Json;
  baseRoot: string;
  absRoot: string;
  dryRun: boolean;
  actions: ExtensionJsMigrationAction[];
}): Promise<void> {
  const { manifest, baseRoot, absRoot, dryRun, actions } = options;
  const copyToPublic = async (from: string, description: string) => {
    const dest = join(absRoot, "public", relative(baseRoot, from));
    if (existsSync(dest) || resolve(from) === resolve(dest) || relative(baseRoot, from).startsWith("public")) return;
    actions.push({ kind: "copy", from, to: dest, description });
    if (!dryRun) {
      await mkdir(dirname(dest), { recursive: true });
      await cp(from, dest, { recursive: true, force: false, errorOnExist: false });
    }
  };
  if (existsSync(join(baseRoot, "_locales"))) await copyToPublic(join(baseRoot, "_locales"), "Copy _locales -> public/_locales");
  const sources = new Set(
    collectStrings([
      manifest["background"],
      manifest["content_scripts"],
      manifest["action"],
      manifest["browser_action"],
      manifest["options_ui"],
      manifest["options_page"],
      manifest["side_panel"],
      manifest["devtools_page"],
      manifest["chrome_url_overrides"],
    ]),
  );
  const patterns: string[] = [];
  for (const entry of (manifest["web_accessible_resources"] as unknown[] | undefined) ?? []) {
    if (typeof entry === "string") patterns.push(entry);
    else if (entry && typeof entry === "object") patterns.push(...(((entry as Json)["resources"] as string[] | undefined) ?? []));
  }
  const dnr = ((manifest["declarative_net_request"] as Json | undefined)?.["rule_resources"] as Array<{ path?: string }> | undefined) ?? [];
  patterns.push(...dnr.flatMap((r) => (typeof r.path === "string" ? [r.path] : [])));
  const all = listFiles(baseRoot).map((f) => relative(baseRoot, f).replaceAll("\\", "/"));
  for (const pattern of new Set(patterns)) {
    const glob = new Bun.Glob(pattern.replace(/^\.?\//, ""));
    for (const file of all) {
      if (sources.has(file) || /\.(tsx?|jsx|html?)$/i.test(file) || !glob.match(file)) continue;
      await copyToPublic(join(baseRoot, file), `Copy ${file} (web_accessible_resources) -> public/${file}`);
    }
  }
}
