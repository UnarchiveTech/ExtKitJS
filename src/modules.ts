// The module API: helpers for writing `ExtkitModule`s (`extkitjs/modules`), and the runner `loadConfig` uses.
import { isAbsolute, join, normalize } from "node:path";
import type { ExtkitContext, ExtkitHooks, ExtkitModule, ExtkitPlugin, ResolvedExtkitConfig } from "./types";

type HookName = keyof ExtkitHooks;
type HookFn<K extends HookName> = NonNullable<ExtkitHooks[K]>;
type AnyHook = (...args: unknown[]) => unknown;

/**
 * Adds a hook without replacing the ones already there: yours runs after the hooks of modules set up before yours.
 * (Hooks you write in `extkit.config.ts` always run after every module's.)
 */
export function addHook<K extends HookName>(config: ResolvedExtkitConfig, name: K, hook: HookFn<K>): void {
  const previous = config.hooks[name] as AnyHook | undefined;
  const next = hook as unknown as AnyHook;
  config.hooks[name] = (
    previous
      ? async (...args: unknown[]) => {
          await previous(...args);
          await next(...args);
        }
      : next
  ) as HookFn<K>;
}

/** `first` runs before `second`, for every hook name either defines. */
export function chainHooks(first: ExtkitHooks, second: ExtkitHooks): ExtkitHooks {
  const out: ExtkitHooks = { ...first };
  const holder = { hooks: out } as ResolvedExtkitConfig;
  for (const name of Object.keys(second) as HookName[]) {
    const hook = second[name];
    if (hook) addHook(holder, name, hook as HookFn<typeof name>);
  }
  return out;
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);

function mergeDefaults(target: Plain, defaults: Plain): Plain {
  const out: Plain = { ...target };
  for (const [key, value] of Object.entries(defaults)) {
    const current = out[key];
    if (!(key in out) || current === undefined) {
      out[key] = structuredClone(value);
    } else if (Array.isArray(current) && Array.isArray(value)) {
      const seen = new Set(current.map((x) => JSON.stringify(x)));
      out[key] = [...current, ...value.filter((x) => !seen.has(JSON.stringify(x)))];
    } else if (isPlain(current) && isPlain(value)) {
      out[key] = mergeDefaults(current, value);
    }
    // Anything else: the value already there wins.
  }
  return out;
}

/**
 * Adds manifest fields as *defaults*: a field the project already sets is never replaced, arrays (`permissions`,
 * `host_permissions`, ...) are unioned, and objects are merged key by key.
 */
export function mergeManifest(config: ResolvedExtkitConfig, defaults: Record<string, unknown>): void {
  config.manifest = mergeDefaults(config.manifest, defaults);
}

/** Adds a Bun plugin to every build pass, unless one with the same name is already there. */
export function addPlugin(config: ResolvedExtkitConfig, plugin: ExtkitPlugin): void {
  if (!config.plugins.some((p) => p.name === plugin.name)) config.plugins = [...config.plugins, plugin];
}

/** Adds an import alias. An alias the project (or extkit) already defines is kept. */
export function addAlias(config: ResolvedExtkitConfig, name: string, path: string): void {
  if (!(name in config.alias)) config.alias = { ...config.alias, [name]: path };
}

/** Adds a compile-time constant (`define`). A constant the project already defines is kept. */
export function addDefine(config: ResolvedExtkitConfig, key: string, value: unknown): void {
  if (!(key in (config.define ?? {}))) config.define = { ...config.define, [key]: value };
}

/** A path inside the output folder: relative, no `..`. */
export function assertOutputPath(relPath: string): string {
  const norm = normalize(relPath).replaceAll("\\", "/");
  if (!relPath || isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || norm === ".." || norm.startsWith("../") || norm === ".") {
    throw new Error(`Output path must be relative and stay inside the extension folder: "${relPath}"`);
  }
  return norm;
}

export type EmitData = string | Uint8Array | ((ctx: ExtkitContext) => string | Uint8Array | Promise<string | Uint8Array>);

/**
 * Writes a file into the built extension (next to `manifest.json`) on every build, and lists it among the build's
 * outputs. `relPath` is relative to the extension root, for example `icons/16.png`.
 */
export function emitFile(config: ResolvedExtkitConfig, relPath: string, data: EmitData): void {
  const rel = assertOutputPath(relPath);
  addHook(config, "build:publicAssets", async (ctx, files) => {
    const dest = join(ctx.config.outDir, rel);
    const bytes = typeof data === "function" ? await data(ctx) : data;
    await Bun.write(dest, bytes); // creates the folders
    if (!files.includes(dest)) files.push(dest);
  });
}

/** True for `extkit dev` builds. */
export function isDevelopment(config: Pick<ResolvedExtkitConfig, "mode">): boolean {
  return config.mode === "development";
}

/**
 * Defines a module. Pass the module, or a function that takes options and returns one (the usual shape for
 * a published module: `modules: [myModule({ ... })]`).
 */
export function defineExtkitModule(mod: ExtkitModule): ExtkitModule;
export function defineExtkitModule<Options>(factory: (options: Options) => ExtkitModule): (options: Options) => ExtkitModule;
export function defineExtkitModule<Options>(
  mod: ExtkitModule | ((options: Options) => ExtkitModule),
): ExtkitModule | ((options: Options) => ExtkitModule) {
  return mod;
}

/**
 * Runs `modules` in order against a resolved config. Hooks they add run first, in module order; `userHooks` run last.
 * A module that is not a module, a repeated name, and a throwing `setup` all stop with a message naming the module.
 */
export async function runModules(
  config: ResolvedExtkitConfig,
  modules: readonly unknown[],
  userHooks: ExtkitHooks = {},
): Promise<void> {
  config.hooks = {};
  const seen = new Set<string>();
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    if (typeof mod === "function") {
      throw new Error(
        `modules[${i}] is a function (${mod.name || "anonymous"}), not a module. Call it to get the module: modules: [${mod.name || "myModule"}()].`,
      );
    }
    const m = mod as Partial<ExtkitModule> | null;
    if (!m || typeof m !== "object" || typeof m.name !== "string" || !m.name.trim() || typeof m.setup !== "function") {
      throw new Error(`modules[${i}] is not a module: it needs a \`name\` and a \`setup(config)\` function (see defineExtkitModule).`);
    }
    if (seen.has(m.name)) throw new Error(`Module "${m.name}" is listed twice. Each module can be used once.`);
    seen.add(m.name);
    try {
      await m.setup(config);
    } catch (err) {
      throw new Error(`Module "${m.name}" failed during setup: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
  }
  config.hooks = chainHooks(config.hooks, userHooks);
}
