import { existsSync, readFileSync } from "node:fs";
import { readDirSorted } from "../util/sorted-fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import {
  type ExtensionJsMigrateResult,
  type ExtensionJsMigrationAction,
  migrateExtensionJsProject,
  readToolboxRc,
} from "./extensionjs-migrate";

type Json = Record<string, unknown>;

/** Manifest keys ExtKitJS builds differently per browser on its own, so vendor-only copies need no manual port. */
const DERIVED_KEYS = new Set(["background", "options_ui"]);

/** Browsers webextension-toolbox calls vendors that ExtKitJS also builds for. */
const SUPPORTED_VENDORS = new Set(["chrome", "firefox", "edge", "opera", "safari"]);

/**
 * Resolves webextension-toolbox's vendor keys (`__chrome__background`, `__chrome|opera__key`) to the Chrome build.
 * Keys that exist only for other vendors are returned separately so the caller can report them.
 */
export function resolveToolboxManifest(raw: Json): {
  manifest: Json;
  otherVendorKeys: Map<string, string[]>;
  chromeScopedKeys: string[];
} {
  const manifest: Json = {};
  const otherVendorKeys = new Map<string, string[]>();
  const chromeScopedKeys: string[] = [];
  const vendorKeys: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(raw)) {
    const match = /^__([a-z0-9_|]+?)__(.+)$/i.exec(key);
    if (!match) {
      manifest[key] = value;
      continue;
    }
    vendorKeys.push([key, value]);
  }
  for (const [key, value] of vendorKeys) {
    const match = /^__([a-z0-9_|]+?)__(.+)$/i.exec(key)!;
    const vendors = match[1]!.toLowerCase().split("|");
    const bare = match[2]!;
    if (vendors.includes("chrome")) {
      manifest[bare] = value;
      if (!vendors.includes("firefox")) chromeScopedKeys.push(bare);
    } else {
      for (const vendor of vendors) otherVendorKeys.set(vendor, [...(otherVendorKeys.get(vendor) ?? []), bare]);
    }
  }
  return { manifest, otherVendorKeys, chromeScopedKeys };
}

/** Lists code files under `dir` (skipping dependencies and build output). */
function listCodeFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readDirSorted(dir)) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listCodeFiles(abs, out);
    else if (/\.(m?[jt]sx?|vue|svelte)$/.test(entry.name)) out.push(abs);
  }
  return out;
}

/**
 * Migrates a webextension-toolbox project. Its source directory (`app/` unless `.webextensiontoolboxrc` says
 * otherwise) holds `manifest.json` with `__vendor__key` keys; name, version and description default to package.json.
 * `process.env.VENDOR` becomes `import.meta.env.BROWSER`, and `webextension-toolbox dev|build <vendor>` scripts
 * become `extkit dev|build [-b vendor]`.
 */
export async function migrateToolboxProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const warnings: string[] = [];
  const extraActions: ExtensionJsMigrationAction[] = [];

  const rc = readToolboxRc(absRoot);
  const srcDir = resolve(absRoot, rc.src ?? "app");
  const manifestPath = join(srcDir, "manifest.json");
  const rel = (p: string) => relative(absRoot, p).replaceAll("\\", "/");

  let manifestOverride: Json | undefined;
  if (existsSync(manifestPath)) {
    let raw: Json | undefined;
    try {
      raw = JSON.parse(await readFile(manifestPath, "utf8")) as Json;
    } catch {
      warnings.push(`${rel(manifestPath)} is not valid JSON; nothing was migrated from it.`);
    }
    if (raw) {
      const { manifest, otherVendorKeys, chromeScopedKeys } = resolveToolboxManifest(raw);
      // webextension-toolbox fills these from package.json when the manifest leaves them out.
      let pkg: { name?: string | undefined; version?: string; description?: string | undefined } = {};
      try {
        pkg = JSON.parse(readFileSync(join(absRoot, "package.json"), "utf8"));
      } catch { /* no package.json */ }
      manifest["name"] ??= pkg.name ?? "extension";
      manifest["version"] ??= pkg.version;
      if (pkg.description) manifest["description"] ??= pkg.description;
      if (manifest["version"] === undefined) delete manifest["version"];
      manifestOverride = manifest;
      extraActions.push({
        kind: "transform",
        from: manifestPath,
        to: join(absRoot, "extkit.config.ts"),
        description: `Resolve vendor keys in ${rel(manifestPath)} for the Chrome build`,
      });
      const scoped = chromeScopedKeys.filter((k) => !DERIVED_KEYS.has(k));
      if (scoped.length > 0) {
        warnings.push(
          `${rel(manifestPath)} limits ${scoped.join(", ")} to Chromium vendors, but they now apply to every browser ` +
            `ExtKitJS builds; move them behind \`manifest: ({ browser }) => ...\` if Firefox or Safari should not get them.`,
        );
      }
      for (const [vendor, allKeys] of otherVendorKeys) {
        // ExtKitJS derives these per browser itself (Firefox gets background.scripts, for example).
        const keys = allKeys.filter((k) => !DERIVED_KEYS.has(k));
        if (keys.length === 0) continue;
        warnings.push(
          `${rel(manifestPath)} has ${vendor}-only keys (${keys.join(", ")}). ExtKitJS builds every browser from one ` +
            `config; port them with \`manifest: ({ browser }) => ...\` in extkit.config.ts if they matter.`,
        );
      }
    }
  } else {
    warnings.push(`No manifest.json found in ${rel(srcDir) || "."}; set "src" in .webextensiontoolboxrc.`);
  }

  // Locale folders are copied verbatim by toolbox; ExtKitJS serves them from public/.
  const localesSrc = join(srcDir, "_locales");
  const localesDest = join(absRoot, "public", "_locales");
  if (existsSync(localesSrc) && !existsSync(localesDest)) {
    extraActions.push({
      kind: "copy",
      from: localesSrc,
      to: localesDest,
      description: "Copy _locales -> public/_locales",
    });
    if (!dryRun) {
      await mkdir(dirname(localesDest), { recursive: true });
      await cp(localesSrc, localesDest, { recursive: true });
    }
  }

  // Scripts.
  const pkgPath = join(absRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      if (pkg.scripts) {
        let changed = false;
        const dropped = new Set<string>();
        for (const [name, cmd] of Object.entries(pkg.scripts)) {
          const next = cmd.replace(
            /\b(?:(?:npx|bunx)\s+)?(?:@webextension-toolbox\/)?webextension-toolbox\s+(dev|build)\s+([a-z_]+)([^&|;]*)/g,
            (_all, command: string, vendor: string, rest: string) => {
              const flags = rest.trim();
              if (flags) dropped.add(flags);
              if (!SUPPORTED_VENDORS.has(vendor)) {
                warnings.push(`Script "${name}" targets "${vendor}", which ExtKitJS does not build; it now builds for Chrome.`);
              }
              const target = SUPPORTED_VENDORS.has(vendor) && vendor !== "chrome" ? ` -b ${vendor}` : "";
              return `extkit ${command}${target}${/\s$/.test(rest) ? " " : ""}`;
            },
          );
          if (next !== cmd) {
            pkg.scripts[name] = next;
            changed = true;
          }
        }
        if (changed) {
          extraActions.push({
            kind: "transform",
            from: pkgPath,
            to: pkgPath,
            description: "Update package.json scripts from webextension-toolbox to extkit",
          });
          if (!dryRun) await writeFile(pkgPath, JSON.stringify({ ...JSON.parse(await readFile(pkgPath, "utf8")), scripts: pkg.scripts }, null, 2) + "\n", "utf8");
        }
        if (dropped.size > 0) {
          warnings.push(
            `Dropped webextension-toolbox flags from scripts (${[...dropped].join("; ")}): ExtKitJS handles ` +
              `minification, source maps, the compiler and auto-reload itself.`,
          );
        }
      }
    } catch { /* unreadable package.json: ensureExtkit* below reports nothing */ }
  }

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    manifestOverride,
    baseRootOverride: srcDir,
  });
  const actions = [...extraActions, ...res.actions];
  warnings.push(...res.warnings.filter((w) => !/^No manifest\.json found; scanning/.test(w)));

  // `process.env.VENDOR` -> `import.meta.env.BROWSER`, in the source tree and the copied entrypoints.
  const rewritten: string[] = [];
  for (const dir of new Set([srcDir, join(absRoot, "entrypoints")])) {
    for (const file of listCodeFiles(dir)) {
      const text = await readFile(file, "utf8");
      if (!text.includes("process.env.VENDOR")) continue;
      rewritten.push(rel(file));
      if (!dryRun) await writeFile(file, text.replaceAll("process.env.VENDOR", "import.meta.env.BROWSER"), "utf8");
    }
  }
  if (rewritten.length > 0) {
    actions.push({
      kind: "transform",
      from: absRoot,
      to: absRoot,
      description: `Replace process.env.VENDOR with import.meta.env.BROWSER in ${rewritten.length} file(s): ${rewritten.join(", ")}`,
    });
  }

  const configFile = rc.config ?? ["webextension-toolbox.config.js", "webextension-toolbox.config.cjs", "webextension-toolbox.config.mjs"].find((f) => existsSync(join(absRoot, f)));
  if (configFile && existsSync(join(absRoot, configFile))) {
    warnings.push(
      `${configFile} customises the webpack build, which ExtKitJS does not run. Port loaders and plugins to ` +
        `extkit.config.ts, or set \`bundler: "vite"\` if you need a plugin pipeline.`,
    );
  }

  return { ...res, actions, warnings };
}
