// Evidence-backed permission justifications & privacy-drift detection for `extkit listing`.
// Reuses the `oxc-parser` AST scanner in `src/quality/permission-usage.ts`.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { analyzeApiUsageCached, permissionForApi } from "../quality/permission-usage";

export interface PermissionEvidenceSite {
  file: string;
  line: number;
  api: string;
}

export interface PrivacyEvidence {
  /** Permission name -> real source call sites (capped per permission for readability). */
  byPermission: Record<string, PermissionEvidenceSite[]>;
  /** Sorted unique external `http(s)://` origins reached by literal `fetch()` calls. */
  externalOrigins: string[];
  /** Privacy-sensitive permissions/APIs detected in source. */
  sensitiveApis: string[];
}

export interface PrivacyDriftReport {
  /** True when the manifest declares AMO `data_collection_permissions.required: ["none"]`. */
  declaresNone: boolean;
  /** True when code reaches external origins or sensitive APIs despite declaring `["none"]`. */
  drift: boolean;
  externalOrigins: string[];
  sensitiveApis: string[];
  reasons: string[];
}

const PRIVACY_SENSITIVE = new Set([
  "cookies",
  "history",
  "bookmarks",
  "browsingData",
  "clipboardRead",
  "geolocation",
  "identity",
  "topSites",
  "webRequest",
]);

const MAX_SITES_PER_PERMISSION = 4;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function externalOriginOf(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (LOCAL_HOSTS.has(u.hostname)) return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/**
 * Scans extension source files under `srcDir` for exact permission call sites,
 * privacy-sensitive APIs, and external `fetch()` origins.
 */
export async function collectPrivacyEvidence(srcDir: string): Promise<PrivacyEvidence> {
  const byPermission: Record<string, PermissionEvidenceSite[]> = {};
  const origins = new Set<string>();
  const sensitive = new Set<string>();

  if (!existsSync(srcDir)) {
    return { byPermission, externalOrigins: [], sensitiveApis: [] };
  }

  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}");
  for await (const rawRel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    const rel = rawRel.replaceAll("\\", "/");
    if (
      rel.startsWith("dist/") ||
      rel.startsWith(".extension") ||
      rel.includes("node_modules/") ||
      rel.includes(".extkit/") ||
      /(^|\/)(tests?|__tests__|__mocks__|e2e)\//.test(rel) ||
      /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/.test(rel) ||
      rel.endsWith(".d.ts")
    ) {
      continue;
    }

    const code = await Bun.file(join(srcDir, rel)).text();
    let usage;
    try {
      usage = analyzeApiUsageCached(rel, code);
    } catch {
      continue;
    }

    for (const use of usage.uses) {
      if (use.guard) continue;
      const perm = permissionForApi(use.path);
      if (!perm) continue;
      if (PRIVACY_SENSITIVE.has(perm)) sensitive.add(perm);
      const list = (byPermission[perm] ??= []);
      const api = use.path.join(".");
      if (
        list.length < MAX_SITES_PER_PERMISSION &&
        !list.some((s) => s.file === rel && s.line === use.line && s.api === api)
      ) {
        list.push({ file: rel, line: use.line, api });
      }
    }

    for (const f of usage.fetches) {
      const origin = externalOriginOf(f.url);
      if (origin) origins.add(origin);
    }
  }

  return {
    byPermission,
    externalOrigins: [...origins].sort(),
    sensitiveApis: [...sensitive].sort(),
  };
}

/** Formats call-site evidence for a single permission as a concise reviewer citation. */
export function formatPermissionEvidence(sites: PermissionEvidenceSite[] | undefined): string {
  if (!sites || sites.length === 0) return "";
  return `Used in: ${sites.map((s) => `\`${s.file}:${s.line}\` (\`${s.api}\`)`).join(", ")}.`;
}

/**
 * Checks whether code behavior drifts from AMO `browser_specific_settings.gecko.data_collection_permissions`.
 */
export function checkPrivacyDrift(
  manifest: Record<string, unknown>,
  evidence: PrivacyEvidence,
): PrivacyDriftReport {
  const bss = manifest.browser_specific_settings as
    | { gecko?: { data_collection_permissions?: { required?: unknown } } }
    | undefined;
  const required = bss?.gecko?.data_collection_permissions?.required;
  const reqList = Array.isArray(required) ? required.filter((x): x is string => typeof x === "string") : [];
  const declaresNone = reqList.length === 1 && reqList[0] === "none";

  const reasons: string[] = [];
  if (declaresNone) {
    if (evidence.externalOrigins.length > 0) {
      reasons.push(
        `Declares data_collection_permissions.required: ["none"] but fetches external origin(s): ${evidence.externalOrigins.join(", ")}.`,
      );
    }
    if (evidence.sensitiveApis.length > 0) {
      reasons.push(
        `Declares data_collection_permissions.required: ["none"] but accesses sensitive API(s): ${evidence.sensitiveApis.join(", ")}.`,
      );
    }
  }

  return {
    declaresNone,
    drift: reasons.length > 0,
    externalOrigins: evidence.externalOrigins,
    sensitiveApis: evidence.sensitiveApis,
    reasons,
  };
}
