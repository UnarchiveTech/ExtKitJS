// Does a manifest match pattern (`https://*.example.com/*`, `<all_urls>`) cover a URL? Used to tell whether a `fetch()`
// target is a host the extension has permission for.

const SCHEMES_FOR_ANY = new Set(["http:", "https:"]);

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`);
}

/** True when `pattern` is a match pattern that grants access to `url`. A malformed pattern or URL covers nothing. */
export function hostPatternCovers(pattern: string, url: string): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (pattern === "<all_urls>") return ["http:", "https:", "ws:", "wss:", "ftp:"].includes(target.protocol);
  const m = /^(\*|https?|wss?|ftp|file):\/\/([^/]*)(\/.*)?$/.exec(pattern);
  if (!m) return false;
  const [, scheme, host, path = "/*"] = m as unknown as [string, string, string, string | undefined];
  const protocol = scheme === "*" ? undefined : `${scheme}:`;
  if (protocol ? target.protocol !== protocol : !SCHEMES_FOR_ANY.has(target.protocol) && !["ws:", "wss:"].includes(target.protocol)) return false;
  const h = target.hostname.toLowerCase();
  const ph = host.toLowerCase();
  if (ph !== "*") {
    if (ph.startsWith("*.")) {
      const base = ph.slice(2);
      if (h !== base && !h.endsWith(`.${base}`)) return false;
    } else if (h !== ph.replace(/:\d+$/, "")) {
      return false;
    }
  }
  return globToRegExp(path).test(`${target.pathname}${target.search}`);
}

/** True when any of the patterns covers the URL. */
export function anyHostPatternCovers(patterns: readonly string[], url: string): boolean {
  return patterns.some((p) => hostPatternCovers(p, url));
}
