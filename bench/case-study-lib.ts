// Pure helpers for `bench/case-study.ts`, kept apart so they can be tested without installing anything.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface DirStats {
  files: number;
  bytes: number;
}

/** File count and total size of a built extension folder (source maps and `.DS_Store` excluded). */
export function dirStats(dir: string): DirStats {
  const stats: DirStats = { files: 0, bytes: 0 };
  if (!existsSync(dir)) return stats;
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (!name.endsWith(".map") && name !== ".DS_Store") {
        stats.files++;
        stats.bytes += statSync(abs).size;
      }
    }
  };
  walk(dir);
  return stats;
}

export interface ManifestDiff {
  /** Top-level keys the original manifest has and the migrated one lacks. */
  missing: string[];
  /** Top-level keys only the migrated manifest has. */
  added: string[];
  /** Keys present in both whose value is not the same (file paths are compared as written, so hashed names differ). */
  changed: string[];
  permissionsEqual: boolean;
  matchesEqual: boolean;
}

const sorted = (v: unknown) => JSON.stringify(Array.isArray(v) ? [...v].sort() : v ?? []);

function contentMatches(m: Record<string, unknown>): string {
  const scripts = Array.isArray(m["content_scripts"]) ? (m["content_scripts"] as Array<{ matches?: string[] | undefined }>) : [];
  return JSON.stringify(scripts.flatMap((s) => s.matches ?? []).sort());
}

/** What changed between the manifest the original tool wrote and the one extkit wrote. */
export function diffManifests(original: Record<string, unknown>, migrated: Record<string, unknown>): ManifestDiff {
  const o = Object.keys(original);
  const m = Object.keys(migrated);
  return {
    missing: o.filter((k) => !m.includes(k)).sort(),
    added: m.filter((k) => !o.includes(k)).sort(),
    changed: o.filter((k) => m.includes(k) && JSON.stringify(original[k]) !== JSON.stringify(migrated[k])).sort(),
    permissionsEqual:
      sorted(original["permissions"]) === sorted(migrated["permissions"]) &&
      sorted(original["host_permissions"]) === sorted(migrated["host_permissions"]),
    matchesEqual: contentMatches(original) === contentMatches(migrated),
  };
}

const BUNDLER_CHUNK_RE = /^(?:(?:assets|content-scripts)\/.+\.(?:js|css)|[^/]+\.[a-f0-9]{6,}\.(?:js|css))$/i;

/** True when every `web_accessible_resources` entry is strictly a bundler-generated JS/CSS chunk (not a user asset). */
export function isBundlerOnlyWar(manifest: Record<string, unknown>): boolean {
  const war = manifest["web_accessible_resources"];
  if (!Array.isArray(war) || war.length === 0) return false;
  return war.every((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const resources = (entry as { resources?: unknown }).resources;
    return (
      Array.isArray(resources) &&
      resources.length > 0 &&
      resources.every((r) => typeof r === "string" && BUNDLER_CHUNK_RE.test(r))
    );
  });
}

export const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
