// Locates a Bun executable. Plain ESM using only Node built-ins so it runs on Node and Bun.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * Returns the path to Bun, or undefined. Order: EXTKIT_BUN, PATH, the default Bun install dir.
 * `exists` and `platform` are injectable for tests.
 */
export function resolveBun({ env = process.env, exists = existsSync, platform = process.platform, home } = {}) {
  const exe = platform === "win32" ? "bun.exe" : "bun";
  const explicit = env.EXTKIT_BUN;
  if (explicit) return exists(explicit) ? explicit : undefined;

  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, exe);
    if (exists(candidate)) return candidate;
  }

  const installDir = env.BUN_INSTALL || join(home ?? safeHome(), ".bun");
  const fallback = join(installDir, "bin", exe);
  return exists(fallback) ? fallback : undefined;
}

function safeHome() {
  try {
    return homedir();
  } catch {
    return "";
  }
}

export const NO_BUN_MESSAGE = `extkit needs the Bun runtime (https://bun.sh), but could not find it.

Install Bun, then run this command again:
  macOS / Linux:  curl -fsSL https://bun.sh/install | bash
  Windows:        powershell -c "irm bun.sh/install.ps1 | iex"
  npm:            npm install -g bun

Already installed somewhere unusual? Set EXTKIT_BUN to the full path of the bun binary.
`;
