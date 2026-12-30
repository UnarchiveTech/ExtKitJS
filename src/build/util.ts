// Small helpers shared by the build passes. Split out of build.ts.
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BuildPassKind, ExtkitPlugin } from "../types";

export function formatBuildLogs(logs: Array<{ level: string; message: string }>) {
  return logs.map((l) => `${l.level}: ${l.message}`).join("\n");
}

/** Drops plugins that do not apply to this output format or pass. */
export function filterPluginsForFormat(
  plugins: ExtkitPlugin[],
  format: "esm" | "iife",
  pass?: BuildPassKind,
): import("bun").BunPlugin[] {
  return plugins.filter((p) => {

    if (pass && p.passes && !p.passes.includes(pass)) return false;
    return true;
  });
}

export async function sanitizeIifeImportMeta(jsPaths: string[], envObj: Record<string, unknown>) {
  const envJson = JSON.stringify(envObj);
  const urlExpr =
    '((typeof chrome!=="undefined"&&chrome.runtime?.getURL)?chrome.runtime.getURL(""):(typeof location!=="undefined"?location.href:""))';
  for (const jsPath of jsPaths) {
    const code = await Bun.file(jsPath).text();
    if (!code.includes("import.meta")) continue;
    const sanitized = code
      .replaceAll("import.meta.env", `(${envJson})`)
      .replaceAll("import.meta.url", urlExpr)
      .replaceAll("import.meta", `({env:${envJson},url:${urlExpr}})`);
    await Bun.write(jsPath, sanitized);
  }
}

/**
 * Guards destructive `rm(outDir)` operations so an accidental root/src/ancestor `outDir`
 * cannot wipe project source files.
 */

/** Records every file a pass reads into `deps`, so the pass cache knows when to rebuild it. */
const IMPORT_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs", ".json", ".vue", ".svelte"];

export function createDepTrackerPlugin(deps: Set<string>): import("bun").BunPlugin {
  const recordPath = (rawPath: string) => {
    if (!rawPath || rawPath.startsWith("extkitjs")) return;
    const clean = rawPath.replace(/\?(ext-url|raw|inline|url|worker)$/, "");
    if (existsSync(clean) && statSync(clean).isFile()) {
      deps.add(resolve(clean));
      return;
    }
    // `import "./hello"` names a file without its extension (or a folder with an index file): the file is what a save changes.
    for (const ext of IMPORT_EXTENSIONS) {
      for (const candidate of [`${clean}${ext}`, join(clean, `index${ext}`)]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          deps.add(resolve(candidate));
          return;
        }
      }
    }
  };
  return {
    name: "extkit-dep-tracker",
    setup(builder) {
      builder.onResolve({ filter: /^\./ }, (args) => {
        if (args.resolveDir) {
          recordPath(resolve(args.resolveDir, args.path));
        }
        return undefined;
      });
      builder.onLoad({ filter: /.*/ }, (args) => {
        recordPath(args.path);
        return undefined;
      });
    },
  };
}

/** True when sources branch on `import.meta.env.BROWSER`, so HTML output cannot be shared across browsers. */
/**
 * Any use of `import.meta.env` other than the members that never differ between browsers: a dotted `BROWSER`, a
 * destructuring, the object passed on. Reading one of the safe members does not count.
 */
export const BROWSER_ENV_USE = /\bimport\.meta\.env\b(?!\.(?:MODE|DEV|PROD|SSR|BASE_URL)\b)/;

export async function detectBrowserEnvBranching(srcDir: string): Promise<boolean> {
  if (!existsSync(srcDir)) return false;
  const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,vue,svelte}");
  for await (const rel of glob.scan({ cwd: srcDir, onlyFiles: true })) {
    const norm = rel.replaceAll("\\", "/");
    if (norm.includes("node_modules/") || norm.includes(".git/") || norm.startsWith("dist/") || norm.startsWith(".extension/") || norm.startsWith(".extkit/")) continue;
    try {
      const txt = await Bun.file(join(srcDir, rel)).text();
      if (BROWSER_ENV_USE.test(txt)) {
        return true;
      }
    } catch { /* ignore */ }
  }
  return false;
}

/**
 * Packages that ship Svelte components often list them under the `svelte` export condition only (`"exports": { ".": { "svelte": "./dist/index.js" } }`),
 * which Bun does not use unless asked. A project that has Svelte installed asks for it, like Vite's Svelte plugin does.
 */
export function svelteConditions(rootDir: string): { conditions: string[] } | Record<string, never> {
  return existsSync(join(rootDir, "node_modules", "svelte", "package.json")) ? { conditions: ["svelte"] } : {};
}
