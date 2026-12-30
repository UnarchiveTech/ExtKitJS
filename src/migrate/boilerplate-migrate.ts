import { existsSync, readFileSync } from "node:fs";
import { readDirSorted } from "../util/sorted-fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { evaluateCjsBundle } from "../util/eval-bundle";
import {
  type ExtensionJsMigrateResult,
  type ExtensionJsMigrationAction,
  migrateExtensionJsProject,
} from "./extensionjs-migrate";

type Json = Record<string, unknown>;

/** The `pnpm`/turbo scripts that have an ExtKitJS equivalent. */
const SCRIPT_MAP: Record<string, string> = {
  dev: "extkit dev",
  "dev:firefox": "extkit dev -b firefox",
  build: "extkit build",
  "build:firefox": "extkit build -b firefox",
  zip: "extkit pack",
  "zip:firefox": "extkit pack -b firefox",
};
/** Scripts that only drive turbo, pnpm or the project's own Vite wrapper; they would fail under ExtKitJS. */
const DROPPED_SCRIPT = /^(base-|clean|e2e|set-global-env|copy-env|postinstall$|module-manager$)/;

/** Workspace packages that only exist to build the project with Vite and turbo. */
const BUILD_TOOL_PACKAGES = new Set(["dev-utils", "hmr", "module-manager", "vite-config", "zipper"]);

function readJson(file: string): Json | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Json;
  } catch {
    return undefined;
  }
}

/**
 * Evaluates `chrome-extension/manifest.ts`. It reads `./package.json` relative to the working directory (the
 * `chrome-extension` folder under turbo), so that path is pinned to the real file; `import type` lines are erased.
 */
async function evaluateManifestModule(file: string): Promise<Json | undefined> {
  const pkgPath = join(dirname(file), "package.json");
  try {
    const built = await Bun.build({
      entrypoints: [file],
      target: "bun",
      format: "cjs",
      plugins: [
        {
          name: "extkit-boilerplate-manifest",
          setup(builder) {
            builder.onLoad({ filter: /manifest\.ts$/ }, async (args) => {
              const text = await Bun.file(args.path).text();
              return {
                contents: text.replace(/(['"])\.\/package\.json\1/g, JSON.stringify(pkgPath)),
                loader: "ts",
              };
            });
          },
        },
      ],
    });
    const out = built.outputs[0];
    if (!built.success || !out) return undefined;
    const mod = evaluateCjsBundle(await out.text(), file, createRequire(file)) as { default?: unknown } | undefined;
    const value = (mod?.default ?? mod) as unknown;
    return value && typeof value === "object" ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

function listFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readDirSorted(dir)) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listFiles(abs, out);
    else out.push(abs);
  }
  return out;
}

/**
 * Migrates chrome-extension-boilerplate-react-vite (and forks). Its manifest lists build outputs (`popup/index.html`,
 * `content/all.iife.js`); this maps each back to the source it was built from, so the pages stay where they are and
 * `entrypoints/*.html` point at them. The shared `packages/*` the pages import become Bun workspaces that resolve to
 * their source, since the originals only resolve after a turbo build.
 */
export async function migrateBoilerplateProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const warnings: string[] = [];
  const extraActions: ExtensionJsMigrationAction[] = [];
  const rel = (p: string) => relative(absRoot, p).replaceAll("\\", "/");
  const write = async (file: string, text: string) => {
    if (!dryRun) await writeFile(file, text, "utf8");
  };
  const copyTree = async (from: string, to: string, description: string) => {
    if (!existsSync(from)) return;
    extraActions.push({ kind: "copy", from, to, description });
    if (dryRun) return;
    await mkdir(dirname(to), { recursive: true });
    await cp(from, to, { recursive: true, force: false, errorOnExist: false });
  };

  const manifestFile = join(absRoot, "chrome-extension", "manifest.ts");
  const raw = await evaluateManifestModule(manifestFile);
  if (!raw) {
    warnings.push("Could not evaluate chrome-extension/manifest.ts; nothing was migrated from it.");
  }

  // Manifest path -> source path.
  const contentScriptNames = new Map<string, string>();
  const unmapped: string[] = [];
  const mapRef = (ref: string): string => {
    if (ref === "background.js") return "chrome-extension/src/background/index.ts";
    const page = /^([\w-]+)\/index\.html$/.exec(ref);
    if (page && existsSync(join(absRoot, "pages", page[1]!, "index.html"))) return `pages/${page[1]}/index.html`;
    const script = /^(content|content-ui|content-runtime)\/([\w-]+)\.iife\.js$/.exec(ref);
    if (script) {
      for (const ext of ["tsx", "ts", "jsx", "js"]) {
        const source = `pages/${script[1]}/src/matches/${script[2]}/index.${ext}`;
        if (existsSync(join(absRoot, source))) {
          contentScriptNames.set(source, `${script[1]}-${script[2]}`);
          return source;
        }
      }
    }
    if (/\.(css)$/.test(ref) && existsSync(join(absRoot, "chrome-extension", "public", ref))) {
      return `chrome-extension/public/${ref}`;
    }
    if (/\.(html|iife\.js)$/.test(ref)) unmapped.push(ref);
    return ref;
  };

  let manifestOverride: Json | undefined;
  if (raw) {
    const manifest = JSON.parse(JSON.stringify(raw)) as Json & {
      background?: { service_worker?: string };
      action?: { default_popup?: string };
      options_page?: string;
      options_ui?: { page?: string };
      chrome_url_overrides?: { newtab?: string };
      devtools_page?: string;
      side_panel?: { default_path?: string };
      content_scripts?: Array<{ js?: string[]; css?: string[] }>;
    };
    if (manifest.background?.service_worker) manifest.background.service_worker = mapRef(manifest.background.service_worker);
    if (manifest.action?.default_popup) manifest.action.default_popup = mapRef(manifest.action.default_popup);
    if (manifest.options_page) manifest.options_page = mapRef(manifest.options_page);
    if (manifest.options_ui?.page) manifest.options_ui.page = mapRef(manifest.options_ui.page);
    if (manifest.chrome_url_overrides?.newtab) manifest.chrome_url_overrides.newtab = mapRef(manifest.chrome_url_overrides.newtab);
    if (manifest.devtools_page) manifest.devtools_page = mapRef(manifest.devtools_page);
    if (manifest.side_panel?.default_path) manifest.side_panel.default_path = mapRef(manifest.side_panel.default_path);
    for (const block of manifest.content_scripts ?? []) {
      if (block.js) block.js = block.js.map(mapRef);
      if (block.css) block.css = block.css.map(mapRef);
    }
    manifestOverride = manifest;
    extraActions.push({
      kind: "transform",
      from: manifestFile,
      to: join(absRoot, "extkit.config.ts"),
      description: "Evaluate chrome-extension/manifest.ts and point its build outputs at their sources",
    });
    if (unmapped.length > 0) {
      warnings.push(`No source found for ${[...new Set(unmapped)].join(", ")} from manifest.ts; those entries were left out.`);
    }
  }

  // Static assets: chrome-extension/public (icons, content.css) -> public/, each page's public/ -> public/<page>/
  // (Vite built every page into dist/<page>/, and the pages fetch their images from there).
  await copyTree(join(absRoot, "chrome-extension", "public"), join(absRoot, "public"), "Copy chrome-extension/public -> public");
  const pagesDir = join(absRoot, "pages");
  const pageNames = readDirSorted(pagesDir).filter((d) => d.isDirectory()).map((d) => d.name);
  for (const name of pageNames) {
    await copyTree(join(pagesDir, name, "public"), join(absRoot, "public", name), `Copy pages/${name}/public -> public/${name}`);
  }
  // Locales: the i18n package keeps them as <lang>/messages.json; the manifest's __MSG_ keys need public/_locales.
  const localesDir = join(absRoot, "packages", "i18n", "locales");
  await copyTree(localesDir, join(absRoot, "public", "_locales"), "Copy packages/i18n/locales -> public/_locales");

  // `@src/x` is a per-page alias set in that page's vite.config; make it a relative import. The content scripts'
  // `../../../dist/<name>/index.css?inline` points at CSS a separate Tailwind step built; use the page's own CSS.
  const aliasRoots: Array<{ dir: string; prefix: string }> = [
    ...pageNames.map((n) => ({ dir: join(pagesDir, n, "src"), prefix: "@src/" })),
    { dir: join(absRoot, "chrome-extension", "src"), prefix: "@src/" },
  ];
  let aliasFiles = 0;
  const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const { dir: srcDir, prefix } of aliasRoots) {
    const aliasRe = new RegExp(`(['"])${escapeRe(prefix)}([^'"]*)\\1`, "g");
    for (const file of listFiles(srcDir)) {
      if (!/\.(m?[jt]sx?|css|scss)$/.test(file)) continue;
      const text = await readFile(file, "utf8");
      let next = text.replace(aliasRe, (_m, q: string, tail: string) => {
        const target = relative(dirname(file), join(srcDir, tail)).replaceAll("\\", "/");
        return `${q}${target.startsWith(".") ? target : `./${target}`}${q}`;
      });
      next = next.replace(/(['"])(?:\.\.\/)+dist\/[\w-]+\/index\.css\?inline\1/g, (_m, q: string) => {
        return `${q}./index.css?inline${q}`;
      });
      if (next !== text) {
        aliasFiles++;
        await write(file, next);
      }
    }
  }
  if (aliasFiles > 0) {
    extraActions.push({
      kind: "transform",
      from: pagesDir,
      to: pagesDir,
      description: `Rewrite @src imports to relative paths in ${aliasFiles} file(s)`,
    });
  }

  // Workspace packages: keep the ones the entrypoints import, resolve them to source, drop the build tooling.
  const packagesDir = join(absRoot, "packages");
  const pkgOf = (name: string) => readJson(join(packagesDir, name, "package.json"));
  const needed = new Set<string>();
  const addNeeded = (name: string) => {
    if (needed.has(name) || BUILD_TOOL_PACKAGES.has(name) || !existsSync(join(packagesDir, name, "package.json"))) return;
    needed.add(name);
    for (const dep of Object.keys((pkgOf(name)?.["dependencies"] as Json | undefined) ?? {})) {
      if (dep.startsWith("@extension/")) addNeeded(dep.slice("@extension/".length));
    }
  };
  for (const dir of [...pageNames.map((n) => join(pagesDir, n)), join(absRoot, "chrome-extension")]) {
    const deps = (readJson(join(dir, "package.json"))?.["dependencies"] as Json | undefined) ?? {};
    for (const dep of Object.keys(deps)) if (dep.startsWith("@extension/")) addNeeded(dep.slice("@extension/".length));
  }
  // Bun reads each package's `extends: "@extension/tsconfig/base"` for its path aliases (`@/*`), so keep it.
  if ([...needed].some((n) => "@extension/tsconfig" in (((pkgOf(n)?.["devDependencies"]) as Json | undefined) ?? {}))) {
    needed.add("tsconfig");
  }
  // Page and package `tailwind.config.ts` files import the shared preset (`@extension/tailwindcss-config`) when Tailwind
  // loads them during the build, so it has to resolve too.
  const hasTailwindConfig = [...pageNames.map((n) => join(pagesDir, n)), ...[...needed].map((n) => join(packagesDir, n))].some((dir) =>
    existsSync(join(dir, "tailwind.config.ts")),
  );
  if (hasTailwindConfig && existsSync(join(packagesDir, "tailwindcss-config", "package.json"))) needed.add("tailwindcss-config");
  for (const name of needed) {
    const pkgPath = join(packagesDir, name, "package.json");
    const pkg = pkgOf(name)!;
    const entry = ["index.mts", "index.ts", "lib/index.ts"].find((f) => existsSync(join(packagesDir, name, f)));
    if (entry && name !== "tsconfig") pkg["main"] = `./${entry}`;
    delete pkg["files"];
    const scripts = { ...((pkg["scripts"] as Record<string, string> | undefined) ?? {}) };
    delete scripts["postinstall"];
    pkg["scripts"] = scripts;
    // Tooling-only workspace dependencies (tsconfig, vite-config, ...) are not workspaces any more.
    for (const field of ["dependencies", "devDependencies"] as const) {
      const deps = { ...((pkg[field] as Record<string, string> | undefined) ?? {}) };
      for (const dep of Object.keys(deps)) {
        if (dep.startsWith("@extension/") && !needed.has(dep.slice("@extension/".length))) delete deps[dep];
        else if (dep.startsWith("@extension/")) deps[dep] = "workspace:*";
      }
      pkg[field] = deps;
    }
    await write(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  }
  // A package's own `@/*` -> `./*` tsconfig path would collide with ExtKitJS's built-in `@` alias (the source folder).
  let packageAliasFiles = 0;
  for (const name of needed) {
    const pkgDir = join(packagesDir, name);
    const tsconfig = readJson(join(pkgDir, "tsconfig.json")) as { compilerOptions?: { paths?: Record<string, string[]> } } | undefined;
    if (!tsconfig?.compilerOptions?.paths?.["@/*"]) continue;
    for (const file of listFiles(pkgDir)) {
      if (!/\.(m?[jt]sx?)$/.test(file)) continue;
      const text = await readFile(file, "utf8");
      const next = text.replace(/(['"])@\/([^'"]*)\1/g, (_m, q: string, tail: string) => {
        const target = relative(dirname(file), join(pkgDir, tail)).replaceAll("\\", "/");
        return `${q}${target.startsWith(".") ? target : `./${target}`}${q}`;
      });
      if (next !== text) {
        packageAliasFiles++;
        await write(file, next);
      }
    }
  }
  if (packageAliasFiles > 0) {
    extraActions.push({
      kind: "transform",
      from: packagesDir,
      to: packagesDir,
      description: `Rewrite @/ imports to relative paths in ${packageAliasFiles} package file(s)`,
    });
  }
  // @extension/i18n builds `lib/i18n.ts` (dev or prod flavour) in a prepare step; the prod one is plain chrome.i18n.
  const i18nIndex = join(packagesDir, "i18n", "lib", "index.ts");
  if (needed.has("i18n") && existsSync(i18nIndex) && existsSync(join(packagesDir, "i18n", "lib", "i18n-prod.ts"))) {
    const text = await readFile(i18nIndex, "utf8");
    if (text.includes("./i18n.js")) {
      await write(i18nIndex, text.replace("./i18n.js", "./i18n-prod.js"));
      extraActions.push({
        kind: "transform",
        from: i18nIndex,
        to: i18nIndex,
        description: "Use packages/i18n's chrome.i18n implementation directly (it was generated by a prepare step)",
      });
    }
  }

  // Root package.json: workspaces + the workspace dependencies, and scripts that do not need pnpm or turbo.
  const rootPkgPath = join(absRoot, "package.json");
  const rootPkg = readJson(rootPkgPath);
  if (rootPkg) {
    const scripts = { ...((rootPkg["scripts"] as Record<string, string> | undefined) ?? {}) };
    const dropped: string[] = [];
    for (const name of Object.keys(scripts)) {
      if (SCRIPT_MAP[name]) scripts[name] = SCRIPT_MAP[name]!;
      else if (DROPPED_SCRIPT.test(name)) {
        delete scripts[name];
        dropped.push(name);
      }
    }
    for (const [name, cmd] of Object.entries(SCRIPT_MAP)) scripts[name] ??= cmd;
    const dependencies = { ...((rootPkg["dependencies"] as Record<string, string> | undefined) ?? {}) };
    for (const name of needed) dependencies[`@extension/${name}`] = "workspace:*";
    // Each page and the background had its own dependencies (webextension-polyfill, ...); the one project owns them now.
    for (const dir of [...pageNames.map((n) => join(pagesDir, n)), join(absRoot, "chrome-extension")]) {
      const own = (readJson(join(dir, "package.json"))?.["dependencies"] as Record<string, string> | undefined) ?? {};
      for (const [dep, range] of Object.entries(own)) {
        if (!dep.startsWith("@extension/")) dependencies[dep] ??= range;
      }
    }
    // Under turbo the workspace list lived in pnpm-workspace.yaml.
    rootPkg["workspaces"] = [...needed].sort().map((n) => `packages/${n}`);
    rootPkg["dependencies"] = dependencies;
    rootPkg["scripts"] = scripts;
    await write(rootPkgPath, JSON.stringify(rootPkg, null, 2) + "\n");
    extraActions.push({
      kind: "transform",
      from: rootPkgPath,
      to: rootPkgPath,
      description: "Make the shared packages Bun workspaces and point scripts at extkit",
    });
    if (dropped.length > 0) {
      warnings.push(`Removed scripts that only drove pnpm, turbo or the Vite wrapper: ${dropped.join(", ")}.`);
    }
  }

  // pnpm's workspace file and lockfile make `bun install` pull every package in the monorepo (including the Vite
  // tooling, whose postinstall scripts call pnpm). The workspaces now live in package.json; Bun writes its own lockfile.
  for (const file of ["pnpm-workspace.yaml", "pnpm-lock.yaml"]) {
    const abs = join(absRoot, file);
    if (!existsSync(abs)) continue;
    extraActions.push({ kind: "transform", from: abs, to: abs, description: `Remove ${file} (replaced by package.json workspaces and bun.lock)` });
    if (!dryRun) await rm(abs);
  }

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    manifestOverride,
    baseRootOverride: absRoot,
    contentScriptName: (jsFile) => contentScriptNames.get(jsFile) ?? jsFile.replace(/.*\//, "").replace(/\.[^.]+$/, ""),
  });
  const actions = [...extraActions, ...res.actions];
  warnings.push(...res.warnings.filter((w) => !/^No manifest\.json found; scanning/.test(w)));

  // The copies in entrypoints/ keep `./index.css?inline`; point them at the page's CSS.
  for (const [source, name] of contentScriptNames) {
    const entry = [".tsx", ".ts", ".jsx", ".js"].map((e) => join(absRoot, "entrypoints", `${name}.content${e}`)).find((f) => existsSync(f));
    if (!entry || dryRun) continue;
    const text = await readFile(entry, "utf8");
    const target = relative(dirname(entry), join(absRoot, dirname(source), "index.css")).replaceAll("\\", "/");
    const next = text.replace(/(['"])\.\/index\.css\?inline\1/g, (_m, q: string) => `${q}${target}?inline${q}`);
    if (next !== text) await writeFile(entry, next, "utf8");
  }
  if (existsSync(join(pagesDir, "content-runtime"))) {
    warnings.push(
      "pages/content-runtime scripts are injected on demand (chrome.scripting.executeScript with " +
        "'/content-runtime/*.iife.js') and are not in the manifest, so they were not migrated. Move them to " +
        "entrypoints/*.ts as unlisted scripts and update the executeScript file list.",
    );
  }
  // Pages the manifest does not list (the devtools panel, opened by path from the devtools page) are still pages:
  // entrypoints/<name>/index.html builds to <name>/index.html, so the path the code uses keeps working.
  const manifestPaths = JSON.stringify(manifestOverride ?? {});
  for (const name of pageNames) {
    const html = join(pagesDir, name, "index.html");
    if (!existsSync(html) || manifestPaths.includes(`"pages/${name}/index.html"`)) continue;
    const dest = join(absRoot, "entrypoints", name, "index.html");
    if (existsSync(dest)) continue;
    const toPage = relative(dirname(dest), join(pagesDir, name)).replaceAll("\\", "/");
    const text = (await readFile(html, "utf8")).replace(
      /\b(src|href)=(["'])(?:\.\/)?(?![a-z][a-z0-9+.-]*:|\/|#)([^"']+)\2/gi,
      (_m, attr: string, q: string, tail: string) => `${attr}=${q}${toPage}/${tail}${q}`,
    );
    actions.push({
      kind: "copy",
      from: html,
      to: dest,
      description: `Add pages/${name} as entrypoints/${name}/index.html (an unlisted page)`,
    });
    if (!dryRun) {
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, text, "utf8");
    }
  }

  // Things the ExtKitJS build does not compile.
  const scss = pageNames
    .flatMap((n) => listFiles(join(pagesDir, n, "src")))
    .filter((f) => /\.(scss|sass)$/.test(f))
    .map(rel);
  if (scss.length > 0) {
    warnings.push(
      `${scss.join(", ")} ${scss.length === 1 ? "is" : "are"} Sass; ExtKitJS does not compile Sass, so the file is ` +
        `copied to the output as is. Rename it to plain CSS (the boilerplate's sample is a single variable) or add a plugin.`,
    );
  }
  warnings.push(
    "Build tooling was not migrated and can be deleted once the build works: turbo.json, " +
      "pages/*/vite.config.mts, pages/*/build.mts, packages/{hmr,vite-config,dev-utils,zipper,module-manager}, " +
      "and the e2e tests in tests/ (they drive a built extension and still work against `extkit build` output).",
  );
  return { ...res, actions, warnings };
}
