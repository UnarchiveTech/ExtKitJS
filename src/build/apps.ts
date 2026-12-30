// Several extensions from one codebase: `src/shared/` is what they have in common and `src/apps/<name>/` what is one extension's own.
// `extkit build --app <name>` builds one of them. Nothing else in the build knows about apps: the chosen app's source is laid out as one tree in
// `.extkit/apps/<name>/src/` (the shared files, with the app's own files laid over them at the same relative paths), and the build reads that
// tree as the project's `src/`. Relative imports keep working because the files keep their places in the tree.
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

export interface AppsConfig {
  /** Folder (under `srcDir`) that holds one folder per extension. Default `apps`. */
  dir?: string;
  /** Folder (under `srcDir`) with what the extensions share. Default `shared`. */
  shared?: string;
  /** The app built when none is named. Without it, naming one is required (unless there is only one). */
  default?: string;
  /**
   * Where the app and the shared folder both have an entrypoint of the same name, the app's replaces the shared one. Name it here (`background: true`)
   * and both are kept instead: both scripts run, shared first. Only an entrypoint that is a single script file in both layers can be merged: a page
   * (HTML) and a folder cannot, and a content script has a default export with its `matches`, which two files cannot share.
   *
   * A stylesheet is not an entrypoint, so it is named by its path under the source folder (`"styles/theme.css": true`). Where both layers have that
   * file, both are used instead of the app's replacing the shared one: the shared rules come first and the app's after, so the app wins a tie.
   * Whatever imports `styles/theme.css` keeps working.
   */
  merge?: Record<string, boolean>;
}

export interface ResolvedApp {
  name: string;
  dir: string;
  sharedDir: string;
  appsDir: string;
  /** The folders the build reads instead of the project's own. */
  srcDir: string;
  entrypointsDir: string;
  publicDir: string;
  /** What `<app>/manifest.json` holds (merged over the manifest of the config). */
  manifest: Record<string, unknown>;
}

/** `loadConfig({ app: ALL_APPS })` reports which apps there are and lays out none. */
export const ALL_APPS = "*";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function appsDirOf(srcDir: string, config: AppsConfig): string {
  return resolve(srcDir, config.dir ?? "apps");
}

export function sharedDirOf(srcDir: string, config: AppsConfig): string {
  return resolve(srcDir, config.shared ?? "shared");
}

/** The apps of a project: the folders under the apps folder (without dot-folders). */
export function listApps(srcDir: string, config: AppsConfig): string[] {
  const dir = appsDirOf(srcDir, config);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && NAME.test(e.name))
    .map((e) => e.name)
    .sort();
}

/** Which app to build: the one asked for, else the configured default, else the only one. */
export function chooseApp(srcDir: string, config: AppsConfig, asked: string | undefined): string {
  const apps = listApps(srcDir, config);
  const wanted = asked ?? config.default;
  if (wanted) {
    if (!NAME.test(wanted) || !apps.includes(wanted)) {
      throw new Error(`There is no app "${wanted}" in ${appsDirOf(srcDir, config)}. ${apps.length > 0 ? `The apps are: ${apps.join(", ")}.` : "That folder has no apps."}`);
    }
    return wanted;
  }
  if (apps.length === 1) return apps[0]!;
  if (apps.length === 0) throw new Error(`The config has "apps", but ${appsDirOf(srcDir, config)} has no folder for an app. Add one (apps/<name>/entrypoints/...).`);
  throw new Error(`This project has several apps (${apps.join(", ")}). Name one: extkit build --app <name>.`);
}

/** An entrypoint's name: a file without its extension, a folder as it is (`popup.html` and `popup/` are both `popup`). */
const keyOf = (name: string, isDirectory: boolean): string => (isDirectory ? name : name.slice(0, name.length - extname(name).length));

/** The files under `dir`, as paths relative to it, without `node_modules` and dot-folders. */
function filesUnder(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name.startsWith(".")) return [];
    const full = join(dir, e.name);
    return e.isDirectory() ? filesUnder(full, base) : [relative(base, full).replaceAll("\\", "/")];
  });
}

const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?)$/;
/** `content`, `content.github`, `github.content`: the names that make a script a content script. */
const isContentScript = (key: string): boolean => /(^|\.)content(\.|$)/.test(key);

const readJson = async (path: string): Promise<Record<string, unknown>> => JSON.parse(await Bun.file(path).text()) as Record<string, unknown>;

async function place(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to);
}

/** The entrypoints folder's top-level names of a layer: `popup` for `popup/` and for `popup.html`. */
function entrypointKeys(dir: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    if (e.name.startsWith(".")) continue;
    const key = keyOf(e.name, e.isDirectory());
    out.set(key, [...(out.get(key) ?? []), e.name]);
  }
  return out;
}

/**
 * Lays out the app's source in `.extkit/apps/<name>/src/` and returns where it is. The folder is made again every time, so a file added or removed
 * since the last build is accounted for. Shared files go in first; the app's own files replace the ones at the same path. An entrypoint of the app
 * replaces the shared one of the same name even when they are written differently (`popup.html` over `popup/index.html`), and
 * `_locales/<language>/messages.json` of the two are merged.
 */
export async function stageApp(rootDir: string, srcDir: string, config: AppsConfig, name: string): Promise<ResolvedApp> {
  const appsDir = appsDirOf(srcDir, config);
  const sharedDir = sharedDirOf(srcDir, config);
  const dir = join(appsDir, name);
  const stageSrc = join(resolve(rootDir), ".extkit", "apps", name, "src");
  const entrypointsDir = join(stageSrc, "entrypoints");
  const publicDir = join(stageSrc, "public");
  await rm(join(stageSrc, ".."), { recursive: true, force: true });
  await mkdir(entrypointsDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });

  const appKeys = entrypointKeys(join(dir, "entrypoints"));
  const sharedKeys = entrypointKeys(join(sharedDir, "entrypoints"));
  // Entrypoints named in `merge` that both layers have, each as one script or stylesheet file: kept both, put in place by hand below.
  const mergeKinds = new Set<string>();
  for (const [key, on] of Object.entries(config.merge ?? {})) {
    const a = appKeys.get(key);
    const b = sharedKeys.get(key);
    if (on && !a && !b && !/\.css$/.test(key)) {
      console.warn(`[extkit] Warning: apps.merge names "${key}", but neither src/shared nor src/apps/${name} has an entrypoint of that name.`);
    }
    if (!on || !a || !b || a.length !== 1 || b.length !== 1) continue;
    if (SCRIPT_FILE.test(a[0]!) && SCRIPT_FILE.test(b[0]!) && !isContentScript(key)) mergeKinds.add(key);
  }
  // Stylesheets named by path in `merge` that both layers have: the shared rules first, then the app's.
  const mergeCss = new Set<string>();
  for (const [key, on] of Object.entries(config.merge ?? {})) {
    const rel = key.replaceAll("\\", "/").replace(/^\/+/, "");
    if (on && rel.endsWith(".css") && existsSync(join(sharedDir, rel)) && existsSync(join(dir, rel))) mergeCss.add(rel);
    // A name that is in neither layer is most likely a typo, and it would otherwise do nothing without a word.
    if (on && rel.endsWith(".css") && !existsSync(join(sharedDir, rel)) && !existsSync(join(dir, rel))) {
      console.warn(`[extkit] Warning: apps.merge names "${key}", but neither src/shared nor src/apps/${name} has that stylesheet.`);
    }
  }
  /** The entrypoint a file belongs to: the first part of its path under `entrypoints/`, and whether that is a folder. */
  const entryOf = (rel: string): { top: string; isDir: boolean } | undefined => {
    if (!rel.startsWith("entrypoints/")) return undefined;
    const rest = rel.slice("entrypoints/".length);
    const slash = rest.indexOf("/");
    return slash === -1 ? { top: rest, isDir: false } : { top: rest.slice(0, slash), isDir: true };
  };
  const isMerged = (rel: string): boolean => {
    const e = entryOf(rel);
    return e !== undefined && !e.isDir && mergeKinds.has(keyOf(e.top, false));
  };
  /** A shared entrypoint the app has its own of, under another spelling (`popup.html` over `popup/index.html`). */
  const isReplacedShared = (rel: string): boolean => {
    const e = entryOf(rel);
    if (!e) return false;
    const own = appKeys.get(keyOf(e.top, e.isDir));
    return own !== undefined && !own.includes(e.top);
  };

  const sharedFiles = filesUnder(sharedDir);
  // The app's manifest.json and extkit.config.* are read by the build, not laid into its source.
  const appFiles = new Set(filesUnder(dir).filter((f) => f !== "manifest.json" && !/^extkit\.config\.[^/]+$/.test(f)));
  for (const rel of sharedFiles) {
    if (appFiles.has(rel) || isReplacedShared(rel) || isMerged(rel) || mergeCss.has(rel)) continue;
    await place(join(sharedDir, rel), join(stageSrc, rel));
  }
  for (const rel of appFiles) {
    if (isMerged(rel) || mergeCss.has(rel)) continue;
    if (sharedFiles.includes(rel) && /^public\/_locales\/[^/]+\/messages\.json$/.test(rel)) {
      const merged = { ...(await readJson(join(sharedDir, rel))), ...(await readJson(join(dir, rel))) };
      await mkdir(dirname(join(stageSrc, rel)), { recursive: true });
      await writeFile(join(stageSrc, rel), JSON.stringify(merged, null, 2) + "\n");
    } else {
      await place(join(dir, rel), join(stageSrc, rel));
    }
  }

  // Merged entrypoints: each layer's file goes to a name that is not an entrypoint (`background-shared.ts`, `background-app.ts`), and a new file under the
  // entrypoint's own name loads the shared one first.
  for (const key of mergeKinds) {
    for (const [layerDir, files, suffix] of [[sharedDir, sharedFiles, "shared"], [dir, [...appFiles], "app"]] as const) {
      const rel = files.find((f) => f.startsWith("entrypoints/") && !f.slice("entrypoints/".length).includes("/") && keyOf(f.slice("entrypoints/".length), false) === key);
      if (rel) await place(join(layerDir, rel), join(entrypointsDir, `${key}-${suffix}${extname(rel)}`));
    }
    await writeFile(join(entrypointsDir, `${key}.ts`), `import "./${key}-shared";\nimport "./${key}-app";\n`);
  }

  // Merged stylesheets: each layer's file goes beside the other under a new name, and the file's own name imports the shared one first.
  for (const rel of mergeCss) {
    const base = rel.slice(0, -".css".length);
    await place(join(sharedDir, rel), join(stageSrc, `${base}.shared.css`));
    await place(join(dir, rel), join(stageSrc, `${base}.app.css`));
    const name = base.slice(base.lastIndexOf("/") + 1);
    await writeFile(join(stageSrc, rel), `@import "./${name}.shared.css";\n@import "./${name}.app.css";\n`);
  }

  const manifestFile = join(dir, "manifest.json");
  const manifest = existsSync(manifestFile) ? (Bun.JSONC.parse(await Bun.file(manifestFile).text()) as Record<string, unknown>) : {};
  return { name, dir, sharedDir, appsDir, srcDir: stageSrc, entrypointsDir, publicDir, manifest };
}

/**
 * Lays an app's `manifest.json` over the manifest of the config: objects are merged by key (`commands`, `icons`, `action`), lists are joined without
 * repeats (`permissions`, `host_permissions`, `content_scripts`), and any other value of the app wins.
 */
export function mergeManifests(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const had = out[key];
    if (Array.isArray(had) && Array.isArray(value)) {
      const seen = new Set(had.map((v) => JSON.stringify(v)));
      out[key] = [...had, ...value.filter((v) => !seen.has(JSON.stringify(v)))];
    } else if (isPlain(had) && isPlain(value)) {
      out[key] = mergeManifests(had, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a path (absolute) belongs to an app other than `name`, so a scan of the sources can leave it out. */
export function isOtherAppsFile(file: string, appsDir: string, name: string): boolean {
  const rel = relative(appsDir, file).replaceAll("\\", "/");
  if (rel.startsWith("..") || rel === "") return false;
  return rel.split("/")[0] !== name && basename(rel) !== "";
}

/**
 * A save in `src/shared/` or `src/apps/<name>/` is a save of the staged copy that the build reads, so the build's caches (which know the staged
 * paths) must be told that path. Paths outside both folders stay as they are. Paths in, and out, are relative to the project.
 */
export function mapChangedToStage(rootDir: string, app: Pick<ResolvedApp, "dir" | "sharedDir" | "srcDir">, changed: string[]): string[] {
  const root = resolve(rootDir);
  return changed.map((file) => {
    const abs = resolve(root, file);
    for (const layer of [app.dir, app.sharedDir]) {
      const rel = relative(layer, abs).replaceAll("\\", "/");
      if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return relative(root, join(app.srcDir, rel)).replaceAll("\\", "/");
    }
    return file;
  });
}
