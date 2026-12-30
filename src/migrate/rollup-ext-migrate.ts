import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { evaluateCjsBundle } from "../util/eval-bundle";
import {
  type ExtensionJsMigrateResult,
  type ExtensionJsMigrationAction,
  findRollupConfig,
  migrateExtensionJsProject,
} from "./extensionjs-migrate";
import { copyManifestStaticAssets, listFiles } from "./migrate-assets";

type Json = Record<string, unknown>;

/**
 * The permissions rollup-plugin-chrome-extension detects in a bundle: `chrome.<api>` / `browser.<api>` (or `chromep.`).
 * Same names and the same pattern as the plugin's `manifest-parser/permissions.ts`.
 */
export const ROLLUP_DETECTED_PERMISSIONS = [
  "alarms", "bookmarks", "contentSettings", "contextMenus", "cookies", "declarativeContent", "declarativeNetRequest",
  "declarativeWebRequest", "desktopCapture", "displaySource", "dns", "documentScan", "downloads", "experimental",
  "fileBrowserHandler", "fileSystemProvider", "fontSettings", "gcm", "geolocation", "history", "identity", "idle",
  "idltest", "management", "nativeMessaging", "notifications", "pageCapture", "platformKeys", "power", "printerProvider",
  "privacy", "processes", "proxy", "sessions", "signedInDevices", "storage", "tabCapture", "topSites", "tts", "ttsEngine",
  "unlimitedStorage", "vpnProvider", "wallpaper", "webNavigation", "webRequest", "webRequestBlocking",
] as const;

/** Which permissions `source` uses, by the plugin's own rule. */
export function detectRollupPermissions(source: string): string[] {
  return ROLLUP_DETECTED_PERMISSIONS.filter((name) => new RegExp(`((chromep?)|(browser))[\\s\\n]*\\.[\\s\\n]*${name}`).test(source));
}

/** A `manifest.ts` / `manifest.js` exports the manifest object; evaluate it (type-only imports are erased). */
async function evaluateManifestModule(file: string): Promise<Json | undefined> {
  try {
    const built = await Bun.build({ entrypoints: [file], target: "bun", format: "cjs" });
    const out = built.outputs[0];
    if (!built.success || !out) return undefined;
    const mod = evaluateCjsBundle(await out.text(), file, createRequire(file)) as { default?: unknown } | undefined;
    const value = mod?.default ?? mod;
    return value && typeof value === "object" ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

/** The manifest a project's rollup config takes as `input`: a literal path, else the usual places. */
function findManifest(absRoot: string, configText: string): string | undefined {
  const literal = /\binput\s*:\s*(['"`])([^'"`]*manifest\.(?:json|[mc]?[jt]s))\1/.exec(configText)?.[2];
  const candidates = [
    ...(literal ? [resolve(absRoot, literal)] : []),
    ...["src", "."].flatMap((d) => ["manifest.json", "manifest.ts", "manifest.js", "manifest.mjs"].map((f) => join(absRoot, d, f))),
  ];
  return candidates.find((f) => existsSync(f));
}

/**
 * Migrates a rollup-plugin-chrome-extension project (the predecessor of the CRXJS Vite plugin). The manifest is the Rollup
 * `input` and names source files; this adds what the plugin did around it: permissions detected from the code (and its
 * `!permission` exclusions), name/version/description from package.json, `_locales` and `web_accessible_resources` assets.
 */
export async function migrateRollupExtensionProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const warnings: string[] = [];
  const extraActions: ExtensionJsMigrationAction[] = [];
  const rel = (p: string) => relative(absRoot, p).replaceAll("\\", "/") || ".";

  const configFile = findRollupConfig(absRoot);
  const configText = configFile ? readFileSync(configFile, "utf8") : "";
  const manifestPath = findManifest(absRoot, configText);
  const baseRoot = manifestPath ? dirname(manifestPath) : absRoot;

  let manifest: Json | undefined;
  if (!manifestPath) {
    warnings.push("No manifest found (the rollup config's `input`, src/manifest.json, manifest.json); nothing was migrated from it.");
  } else if (/\.json$/.test(manifestPath)) {
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Json;
    } catch {
      warnings.push(`${rel(manifestPath)} is not valid JSON; nothing was migrated from it.`);
    }
  } else {
    manifest = await evaluateManifestModule(manifestPath);
    if (!manifest) warnings.push(`Could not evaluate ${rel(manifestPath)}; nothing was migrated from it.`);
  }

  if (manifest) {
    // Permissions: detected from the code like the plugin did, `!name` entries excluded.
    const declared = ((manifest["permissions"] as unknown[] | undefined) ?? []).filter((p): p is string => typeof p === "string");
    const excluded = new Set(declared.filter((p) => p.startsWith("!")).map((p) => p.slice(1)));
    const code = listFiles(baseRoot)
      .filter((f) => /\.(m?[jt]sx?|html?|vue|svelte)$/.test(f) && !/(\.test\.|\.spec\.|__tests__)/.test(f))
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    const detected = detectRollupPermissions(code).filter((p) => !excluded.has(p) && !declared.includes(p));
    const permissions = [...new Set([...declared.filter((p) => !p.startsWith("!")), ...detected])].filter((p) => !excluded.has(p));
    if (permissions.length > 0 || declared.length > 0) manifest["permissions"] = permissions;
    if (detected.length > 0) {
      warnings.push(
        `rollup-plugin-chrome-extension added permissions by scanning the code; they are now listed in the manifest: ` +
          `${detected.join(", ")}. Review them (the scan covers every source file, so a permission only an unused file ` +
          `mentions is included); prefix a name with "!" in the old manifest to see how it was excluded.`,
      );
    }
    if (excluded.size > 0) {
      warnings.push(`Permissions excluded with "!" in the old manifest and left out: ${[...excluded].join(", ")}.`);
    }
    await copyManifestStaticAssets({ manifest, baseRoot, absRoot, dryRun, actions: extraActions });
    extraActions.push({
      kind: "transform",
      from: manifestPath!,
      to: join(absRoot, "extkit.config.ts"),
      description: `Read the manifest from ${rel(manifestPath!)}`,
    });
  }

  // Plugin options and the other Rollup plugins have no ExtKitJS counterpart to carry over.
  const notes: string[] = [];
  if (/\bextendManifest\b/.test(configText)) notes.push("`extendManifest` (move what it changed into `manifest` in extkit.config.ts)");
  if (/\bbrowserPolyfill\b/.test(configText)) notes.push("`browserPolyfill` (use the `browser` export of `extkitjs/client`)");
  if (/\bpublicKey\b/.test(configText)) notes.push("`publicKey` (set `key` in the manifest)");
  if (/\bpkg\s*:/.test(configText)) notes.push("`pkg`");
  if (/\bdynamicImportWrapper\b/.test(configText)) notes.push("`dynamicImportWrapper` (ExtKitJS bundles scripts as plain files, so no wrapper is needed)");
  if (notes.length > 0) {
    warnings.push(`${configFile ? basename(configFile) : "The rollup config"} sets chromeExtension() options that ExtKitJS does not read: ${notes.join("; ")}.`);
  }
  const plugins = [...configText.matchAll(/from\s+['"]((?:@rollup\/plugin-|rollup-plugin-)(?!chrome-extension)[^'"]+)['"]/g)].map((m) => m[1]!);
  if (plugins.length > 0) {
    warnings.push(
      `The rollup config's other plugins (${[...new Set(plugins)].join(", ")}) are not run. ExtKitJS bundles TypeScript, JSX, ` +
        `CommonJS, node_modules and CSS itself; port anything else to \`plugins\` in extkit.config.ts.`,
    );
  }

  // Scripts: `rollup -c` / `rollup -c -w` -> `extkit build` / `extkit dev`.
  const pkgPath = join(absRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as Json & { scripts?: Record<string, string> };
      let changed = false;
      const dropped = new Set<string>();
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        const next = cmd.replace(/\brollup\s+([^&|;]*)/g, (_all, rest: string) => {
          const tokens = rest.trim().split(/\s+/).filter(Boolean);
          let watch = false;
          for (let i = 0; i < tokens.length; i++) {
            const t = tokens[i]!;
            if (t === "-w" || t === "--watch" || /^-[a-z]*w[a-z]*$/.test(t)) watch = true;
            if (t === "-c" || t === "--config") {
              if (tokens[i + 1] && !tokens[i + 1]!.startsWith("-")) i++;
              continue;
            }
            if (/^-[a-z]+$/.test(t) && !/[^cw]/.test(t.slice(1))) continue;
            if (t === "-w" || t === "--watch") continue;
            if (t.startsWith("-")) {
              const value = !t.includes("=") && tokens[i + 1] && !tokens[i + 1]!.startsWith("-") ? ` ${tokens[++i]}` : "";
              dropped.add(`${t}${value}`);
            }
          }
          return `extkit ${watch ? "dev" : "build"}${/\s$/.test(rest) ? " " : ""}`;
        });
        if (next !== cmd) {
          pkg.scripts![name] = next;
          changed = true;
        }
      }
      if (changed) {
        extraActions.push({ kind: "transform", from: pkgPath, to: pkgPath, description: "Update package.json scripts from rollup to extkit" });
        if (!dryRun) await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
      }
      if (dropped.size > 0) warnings.push(`Dropped rollup flags from scripts (${[...dropped].join("; ")}): ExtKitJS has no equivalent.`);
    } catch { /* unreadable package.json */ }
  }

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    ...(manifest ? { manifestOverride: manifest } : {}),
    baseRootOverride: baseRoot,
    manifestDefaultsFromPackage: true,
  });
  warnings.push(...res.warnings.filter((w) => !/^No manifest\.json found; scanning/.test(w)));
  if (configFile) warnings.push(`${rel(configFile)} and the rollup dependencies are no longer used and can be removed once the build works.`);
  return { ...res, actions: [...extraActions, ...res.actions], warnings };
}

