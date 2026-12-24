import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import {
  type ExtensionJsMigrateResult,
  type ExtensionJsMigrationAction,
  findParcelManifest,
  migrateExtensionJsProject,
  parcelParcelrc,
} from "./extensionjs-migrate";
import { collectStrings, copyManifestStaticAssets } from "./migrate-assets";

type Json = Record<string, unknown>;

/** Parcel flags that ExtKitJS has an equal for, or none is needed for: dropped without a note. */
const HARMLESS_FLAGS = new Set([
  "--config",
  "--host",
  "--no-source-maps",
  "--no-cache",
  "--no-optimize",
  "--no-scope-hoist",
  "--no-autoinstall",
  "--no-content-hash",
  "--no-hmr",
  "--open",
  "-o",
]);
const BOOLEAN_FLAGS = new Set([...HARMLESS_FLAGS].filter((f) => f !== "--config" && f !== "--host"));
const PREPROCESSED = /\.(scss|sass|less|styl|stylus|pcss)$/i;

/**
 * Migrates a Parcel web-extension project (`parcel build manifest.json --config @parcel/config-webextension`).
 * Parcel's manifest points at source files (`background.ts`, `popup/index.html`), so it feeds the generic migrator
 * as it is; this adds what Parcel did on its own: `_locales`, files matched by `web_accessible_resources` globs,
 * and `parcel build|watch` scripts.
 */
export async function migrateParcelProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const warnings: string[] = [];
  const extraActions: ExtensionJsMigrationAction[] = [];
  const rel = (p: string) => relative(absRoot, p).replaceAll("\\", "/") || ".";

  const manifestPath = findParcelManifest(absRoot);
  const baseRoot = manifestPath ? dirname(manifestPath) : absRoot;
  let manifest: Json | undefined;
  if (manifestPath) {
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Json;
    } catch {
      warnings.push(`${rel(manifestPath)} is not valid JSON; nothing was migrated from it.`);
    }
  } else {
    warnings.push("No manifest.json found (looked at the path in the parcel script, src/manifest.json and manifest.json).");
  }

  // Files Parcel compiled that ExtKitJS cannot: Sass, Less, Stylus.
  if (manifest) {
    const preprocessed = [...new Set(collectStrings(manifest).filter((s) => PREPROCESSED.test(s)))];
    const pages = collectStrings(manifest).filter((s) => /\.html?$/i.test(s));
    for (const page of pages) {
      const file = join(baseRoot, page);
      if (!existsSync(file)) continue;
      for (const m of readFileSync(file, "utf8").matchAll(/(?:href|src)=["']([^"']+)["']/g)) {
        if (PREPROCESSED.test(m[1]!)) preprocessed.push(m[1]!);
      }
    }
    if (preprocessed.length > 0) {
      warnings.push(
        `${[...new Set(preprocessed)].join(", ")} ${preprocessed.length === 1 ? "is" : "are"} compiled by Parcel but ExtKitJS builds ` +
          `plain CSS only. Compile them to CSS, or add a plugin, before building.`,
      );
    }
  }

  // Parcel copied `_locales` next to the manifest and expanded `web_accessible_resources` globs against its folder.
  if (manifest) await copyManifestStaticAssets({ manifest, baseRoot, absRoot, dryRun, actions: extraActions });

  // Scripts: `parcel build|watch|serve <manifest> [flags]` -> `extkit build|dev`.
  const pkgPath = join(absRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as Json & { scripts?: Record<string, string> };
      const dropped = new Set<string>();
      let changed = false;
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        const next = cmd.replace(/\bparcel\s+(build|watch|serve)\b([^&|;]*)/g, (_all, sub: string, rest: string) => {
          const tokens = rest.trim().split(/\s+/).filter(Boolean);
          for (let i = 0; i < tokens.length; i++) {
            const t = tokens[i]!;
            if (/manifest\.json$/.test(t) || !t.startsWith("-")) continue;
            const takesValue = !BOOLEAN_FLAGS.has(t) && tokens[i + 1] !== undefined && !tokens[i + 1]!.startsWith("-") && !/manifest\.json$/.test(tokens[i + 1]!);
            const text = takesValue ? `${t} ${tokens[i + 1]}` : t;
            if (!HARMLESS_FLAGS.has(t)) dropped.add(text);
            if (takesValue) i++;
          }
          return `extkit ${sub === "build" ? "build" : "dev"}${/\s$/.test(rest) ? " " : ""}`;
        });
        if (next !== cmd) {
          pkg.scripts![name] = next;
          changed = true;
        }
      }
      if (changed) {
        extraActions.push({ kind: "transform", from: pkgPath, to: pkgPath, description: "Update package.json scripts from parcel to extkit" });
        if (!dryRun) await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
      }
      if (dropped.size > 0) {
        warnings.push(
          `Dropped Parcel flags from scripts (${[...dropped].join("; ")}): ExtKitJS picks the output folder ` +
            `(.extension/<browser>-mv3), port, source maps and optimisation itself. Use \`-b <browser>\` to choose a target browser.`,
        );
      }
      for (const key of ["alias", "targets", "browserslist", "@parcel/resolver-default", "@parcel/transformer-js", "staticFiles"]) {
        if (key in pkg) {
          warnings.push(
            `package.json "${key}" configures Parcel and is not read by ExtKitJS` +
              (key === "alias" ? "; move aliases to `alias` in extkit.config.ts." : "."),
          );
        }
      }
    } catch { /* unreadable package.json: the generic migrator reports nothing either */ }
  }
  const parcelrc = parcelParcelrc(absRoot);
  if (parcelrc.custom) {
    warnings.push(
      ".parcelrc has more than `extends: \"@parcel/config-webextension\"` (custom transformers, resolvers or " +
        "reporters). ExtKitJS does not run Parcel plugins; port them to extkit.config.ts plugins.",
    );
  }

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    ...(manifest ? { manifestOverride: manifest } : {}),
    baseRootOverride: baseRoot,
  });
  warnings.push(...res.warnings.filter((w) => !/^No manifest\.json found; scanning/.test(w)));
  if (parcelrc.exists || existsSync(join(absRoot, ".parcel-cache"))) {
    warnings.push("`.parcelrc` and the `parcel` / `@parcel/*` dependencies are no longer used and can be removed once the build works.");
  }
  return { ...res, actions: [...extraActions, ...res.actions], warnings };
}
