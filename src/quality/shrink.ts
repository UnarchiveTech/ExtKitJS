import { existsSync } from "node:fs";
import { join } from "node:path";

const CONFIG_NAMES = ["extkit.config.ts", "extkit.config.mts", "extkit.config.js", "extkit.config.mjs", "extkit.config.json"];

const MANIFEST_PERMISSIONS_RE = /(\bmanifest\s*:\s*\{[\s\S]*?\bpermissions\s*:\s*\[)([^\]]*)(\])/;

/** The text of a plain string literal, or undefined for anything else (a variable, a spread, a call). */
function literal(item: string): string | undefined {
  const m = /^(["'`])([^"'`\\]*)\1$/.exec(item);
  return m ? m[2] : undefined;
}

/**
 * Removes permissions from the `manifest.permissions` array of a TypeScript or JavaScript config. Entries that are not
 * plain string literals stay as they are. Returns undefined when the array cannot be edited safely (it has comments,
 * or no static `manifest.permissions` array).
 */
export function removeFromPermissionsSource(src: string, remove: ReadonlySet<string>): string | undefined {
  const m = MANIFEST_PERMISSIONS_RE.exec(src);
  if (!m) return undefined;
  const inner = m[2]!;
  if (inner.includes("//") || inner.includes("/*")) return undefined;
  const kept = inner
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "" && !remove.has(literal(s) ?? "\0"));
  const multiline = inner.includes("\n");
  const body = multiline && kept.length > 0 ? `\n${kept.map((k) => `      ${k},`).join("\n")}\n    ` : kept.join(", ");
  return src.replace(MANIFEST_PERMISSIONS_RE, (_all, open: string, _inner: string, close: string) => `${open}${body}${close}`);
}

/** Removes the given permissions from the project's config file. Returns false when it cannot be done automatically. */
export async function removePermissionsFromConfig(rootDir: string, remove: ReadonlySet<string>): Promise<boolean> {
  const name = CONFIG_NAMES.find((f) => existsSync(join(rootDir, f)));
  if (!name) return false;
  const path = join(rootDir, name);
  if (name === "extkit.config.json") {
    try {
      const parsed = (await Bun.file(path).json()) as { manifest?: { permissions?: unknown } };
      const perms = parsed.manifest?.permissions;
      if (!Array.isArray(perms)) return false;
      parsed.manifest!.permissions = perms.filter((p) => typeof p !== "string" || !remove.has(p));
      await Bun.write(path, JSON.stringify(parsed, null, 2) + "\n");
      return true;
    } catch {
      return false;
    }
  }
  const updated = removeFromPermissionsSource(await Bun.file(path).text(), remove);
  if (updated === undefined) return false;
  await Bun.write(path, updated);
  return true;
}
