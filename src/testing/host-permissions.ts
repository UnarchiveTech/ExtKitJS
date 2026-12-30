// Chrome asks the user before it grants a site permission that the manifest lists as optional, and a test cannot answer. For a test that needs website access the
// permissions are moved, on the throwaway copy of the build, to where Chrome grants them at install. Nothing in the project's own build changes.

const isHostPattern = (permission: string) => permission === "<all_urls>" || /^(\*|https?|wss?|ftp|file):\/\//.test(permission) || /^\*:\/\//.test(permission);

type Manifest = Record<string, unknown> & { manifest_version?: number };

/**
 * Moves the host permissions that a manifest asks for only when needed (\`optional_host_permissions\`, host patterns in \`optional_permissions\`, host patterns written in the
 * MV3 \`permissions\` list by mistake) to the ones Chrome grants at install. Gives the manifest and what was moved.
 */
export function grantHostPermissions(manifest: Manifest): { manifest: Manifest; moved: string[] } {
  const next: Manifest = { ...manifest };
  const mv3 = manifest.manifest_version === 3;
  const list = (key: string): string[] => (Array.isArray(next[key]) ? (next[key] as unknown[]).filter((p): p is string => typeof p === "string") : []);
  const moved: string[] = [];
  const take = (key: string, onlyHosts: boolean) => {
    const all = list(key);
    const taken = all.filter((p) => !onlyHosts || isHostPattern(p));
    if (taken.length === 0) return;
    moved.push(...taken);
    const rest = all.filter((p) => !taken.includes(p));
    if (rest.length > 0) next[key] = rest;
    else delete next[key];
  };
  if (mv3) {
    take("optional_host_permissions", false);
    take("optional_permissions", true);
    take("permissions", true);
    next.host_permissions = [...new Set([...list("host_permissions"), ...moved])];
  } else {
    take("optional_permissions", true);
    next.permissions = [...new Set([...list("permissions"), ...moved])];
  }
  return { manifest: next, moved: [...new Set(moved)] };
}
