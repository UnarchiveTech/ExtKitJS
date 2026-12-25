/**
 * Adds permissions to the `manifest.permissions` array of an `extkit.config.ts` (or `.js`, `.jsonc`) without a parser.
 * The edit must land in the right object and leave the file readable, so it reads the text the way a tokenizer would:
 * strings, template literals and comments are skipped, and only a `permissions` key directly inside `manifest` counts
 * (not `host_permissions`, not one in another object). Returns undefined when the file has no such array to patch.
 */
export function addManifestPermissions(src: string, additions: string[]): string | undefined {
  if (additions.length === 0) return src;
  const start = /["']?\bmanifest["']?\s*:\s*\{/.exec(src);
  if (!start) return undefined;

  /** The index after a string, template or comment that begins at `i`, or `i` when none does. */
  const skip = (i: number): number => {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      for (let j = i + 1; j < src.length; j++) {
        if (src[j] === "\\") j++;
        else if (src[j] === c) return j + 1;
      }
      return src.length;
    }
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      return nl === -1 ? src.length : nl;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      return end === -1 ? src.length : end + 2;
    }
    return i;
  };

  let depth = 0;
  for (let i = start.index + start[0].length; i < src.length; ) {
    // The key is looked for before strings are skipped: a quoted key is a string.
    const key = depth === 0 && !/[\w$]/.test(src[i - 1] ?? " ") ? /^["']?permissions["']?\s*:\s*\[/.exec(src.slice(i, i + 40)) : null;
    const next = key ? i : skip(i);
    if (next !== i) {
      i = next;
      continue;
    }
    const ch = src[i]!;
    if (!key && (ch === "{" || ch === "[" || ch === "(")) depth++;
    else if (!key && (ch === "}" || ch === "]" || ch === ")")) {
      depth--;
      if (depth < 0) return undefined; // left the manifest object without finding the array
    } else if (key) {
      {
        const open = i + key[0].length; // just after "["
        let j = open;
        let hasComment = false;
        let nested = 0;
        for (; j < src.length; ) {
          const s = skip(j);
          if (s !== j) {
            if (src[j] === "/") hasComment = true;
            j = s;
            continue;
          }
          if (src[j] === "[") nested++;
          else if (src[j] === "]") {
            if (nested === 0) break;
            nested--;
          }
          j++;
        }
        if (j >= src.length) return undefined;
        const inner = src.slice(open, j);
        const list = additions.map((p) => JSON.stringify(p)).join(", ");
        // A comment can end the last line of the array, so the new names go first when there is one.
        if (inner.trim() === "") return `${src.slice(0, open)}${list}${src.slice(j)}`;
        if (hasComment) return `${src.slice(0, open)}${list}, ${src.slice(open)}`;
        return `${src.slice(0, open)}${inner.replace(/,\s*$/, "").replace(/\s+$/, "")}, ${list}${src.slice(j)}`;
      }
    }
    i++;
  }
  return undefined;
}
