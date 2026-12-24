import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildExtension, loadConfig } from "../src";
import {
  addAlias,
  addDefine,
  addHook,
  addPlugin,
  assertOutputPath,
  chainHooks,
  defineExtkitModule,
  emitFile,
  isDevelopment,
  mergeManifest,
  runModules,
} from "../src/modules";
import type { ExtkitModule, ResolvedExtkitConfig } from "../src/types";

const TMP = join(import.meta.dir, ".tmp-modules");
const SRC = join(import.meta.dir, "..", "src");
let n = 0;

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

/** A project folder with a background entrypoint and the given `extkit.config.ts` body. */
async function project(config: string, extra: Record<string, string | Uint8Array> = {}): Promise<string> {
  const dir = join(TMP, `p${n++}`);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "mod-test", version: "1.2.3" }));
  await Bun.write(join(dir, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(join(dir, "extkit.config.ts"), config);
  for (const [rel, data] of Object.entries(extra)) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await Bun.write(join(dir, rel), data);
  }
  return dir;
}

const fakeConfig = (over: Partial<ResolvedExtkitConfig> = {}): ResolvedExtkitConfig =>
  ({
    mode: "production",
    rootDir: "/proj",
    manifestVersion: 3,
    manifest: {},
    plugins: [],
    hooks: {},
    alias: { "@": "/proj/src" },
    outDir: "/out",
    ...over,
  }) as unknown as ResolvedExtkitConfig;

describe("helpers", () => {
  test("addHook keeps earlier hooks and runs them first; chainHooks runs the first set first", async () => {
    const calls: string[] = [];
    const c = fakeConfig();
    addHook(c, "build:before", () => void calls.push("a"));
    addHook(c, "build:before", async () => {
      await Promise.resolve();
      calls.push("b");
    });
    await c.hooks["build:before"]!(c);
    expect(calls).toEqual(["a", "b"]);
    const chained = chainHooks(c.hooks, { "build:before": () => void calls.push("user"), "build:done": () => void calls.push("done") });
    calls.length = 0;
    await chained["build:before"]!(c);
    await chained["build:done"]!({} as never);
    expect(calls).toEqual(["a", "b", "user", "done"]);
  });

  test("mergeManifest fills defaults, never replaces what the project set, unions arrays, merges objects, and does not touch the original", () => {
    const original = { name: "mine", permissions: ["tabs"], action: { default_title: "T" } };
    const c = fakeConfig({ manifest: original });
    mergeManifest(c, {
      name: "module's",
      version: "9",
      permissions: ["tabs", "storage"],
      action: { default_title: "other", default_popup: "p.html" },
      content_security_policy: { extension_pages: "x" },
    });
    expect(c.manifest).toEqual({
      name: "mine",
      version: "9",
      permissions: ["tabs", "storage"],
      action: { default_title: "T", default_popup: "p.html" },
      content_security_policy: { extension_pages: "x" },
    });
    expect(original).toEqual({ name: "mine", permissions: ["tabs"], action: { default_title: "T" } });
    // Defaults are copied, so changing the config later cannot change the module's object.
    const shared = { icons: { "16": "a.png" } };
    mergeManifest(c, shared);
    (c.manifest.icons as Record<string, string>)["16"] = "changed";
    expect(shared.icons["16"]).toBe("a.png");
  });

  test("addPlugin, addAlias and addDefine add once and keep what is already there", () => {
    const c = fakeConfig({ define: { KEEP: 1 } });
    const plugin = { name: "p", setup() {} };
    addPlugin(c, plugin);
    addPlugin(c, { name: "p", setup() {} });
    expect(c.plugins).toHaveLength(1);
    addAlias(c, "@", "/other");
    addAlias(c, "~lib", "/lib");
    expect(c.alias).toEqual({ "@": "/proj/src", "~lib": "/lib" });
    addDefine(c, "KEEP", 2);
    addDefine(c, "NEW", 3);
    expect(c.define).toEqual({ KEEP: 1, NEW: 3 });
  });

  test("assertOutputPath accepts a path inside the extension and refuses the rest", () => {
    expect(assertOutputPath("icons/16.png")).toBe("icons/16.png");
    expect(assertOutputPath("a\\b.txt")).toBe("a/b.txt");
    for (const bad of ["", ".", "..", "../x", "a/../../x", "/etc/passwd", "C:\\x", "C:/x"]) {
      expect(() => assertOutputPath(bad), JSON.stringify(bad)).toThrow(/must be relative/);
    }
  });

  test("isDevelopment follows the config's mode", () => {
    expect(isDevelopment({ mode: "development" })).toBe(true);
    expect(isDevelopment({ mode: "production" })).toBe(false);
  });

  test("defineExtkitModule returns what it is given, module or factory", () => {
    const mod: ExtkitModule = { name: "m", setup() {} };
    expect(defineExtkitModule(mod)).toBe(mod);
    const factory = (o: { x: number }): ExtkitModule => ({ name: `m${o.x}`, setup() {} });
    expect(defineExtkitModule(factory)).toBe(factory);
  });
});

describe("runModules", () => {
  test("runs modules in order; the project's own hooks run after every module's", async () => {
    const order: string[] = [];
    const c = fakeConfig();
    const mk = (name: string): ExtkitModule => ({
      name,
      setup(config) {
        order.push(`setup ${name}`);
        addHook(config, "build:before", () => void order.push(`hook ${name}`));
      },
    });
    await runModules(c, [mk("a"), mk("b")], { "build:before": () => void order.push("hook user") });
    await c.hooks["build:before"]!(c);
    expect(order).toEqual(["setup a", "setup b", "hook a", "hook b", "hook user"]);
  });

  test("with no modules the project's hooks are used as they are", async () => {
    const c = fakeConfig();
    const hook = () => {};
    await runModules(c, [], { "build:done": hook });
    expect(c.hooks["build:done"]).toBe(hook);
  });

  test("a module that was not called, something that is not a module, and a repeated name are refused", async () => {
    function myModule() {
      return { name: "x", setup() {} };
    }
    await expect(runModules(fakeConfig(), [myModule])).rejects.toThrow(/modules\[0\] is a function \(myModule\).*myModule\(\)/);
    await expect(runModules(fakeConfig(), [{ name: "x" }])).rejects.toThrow(/modules\[0\] is not a module/);
    await expect(runModules(fakeConfig(), [null])).rejects.toThrow(/modules\[0\] is not a module/);
    await expect(runModules(fakeConfig(), [{ name: " ", setup() {} }])).rejects.toThrow(/not a module/);
    const m = { name: "twice", setup() {} };
    await expect(runModules(fakeConfig(), [m, { ...m }])).rejects.toThrow(/Module "twice" is listed twice/);
  });

  test("a failing setup names the module and keeps the cause", async () => {
    const boom = new Error("disk full");
    const err = await runModules(fakeConfig(), [
      {
        name: "bad-one",
        setup() {
          throw boom;
        },
      },
    ]).then(() => undefined, (e: unknown) => e as Error);
    expect(err?.message).toBe('Module "bad-one" failed during setup: disk full');
    expect(err?.cause).toBe(boom);
    const asyncErr = await runModules(fakeConfig(), [{ name: "late", setup: async () => Promise.reject("nope") }]).then(() => undefined, (e: unknown) => e as Error);
    expect(asyncErr?.message).toBe('Module "late" failed during setup: nope');
  });
});

describe("modules in a real project", () => {
  test("loadConfig runs modules, tells them the mode, and keeps the project's hooks last", async () => {
    const dir = await project(`
      import { addHook, mergeManifest } from ${JSON.stringify(join(SRC, "modules"))};
      export default {
        manifest: { name: "From project" },
        hooks: { "build:before": () => { globalThis.__order.push("user"); } },
        modules: [{
          name: "probe",
          setup(config) {
            globalThis.__order.push("setup:" + config.mode);
            mergeManifest(config, { name: "From module", description: "module description" });
            addHook(config, "build:before", () => { globalThis.__order.push("module"); });
          },
        }],
      };
    `);
    const g = globalThis as { __order?: string[] };
    g.__order = [];
    const dev = await loadConfig(dir, { mode: "development" });
    expect(dev.mode).toBe("development");
    expect(dev.manifest).toMatchObject({ name: "From project", description: "module description" });
    await dev.hooks["build:before"]!(dev);
    expect(g.__order).toEqual(["setup:development", "module", "user"]);
    expect((await loadConfig(dir)).mode).toBe("production");
    delete g.__order;
  });

  test("emitFile puts a file in the built extension and in the build's outputs, on every build", async () => {
    const dir = await project(`
      import { emitFile } from ${JSON.stringify(join(SRC, "modules"))};
      export default { modules: [{ name: "emit", setup(config) {
        emitFile(config, "generated/hello.txt", (ctx) => "hello from " + ctx.config.mode);
        emitFile(config, "generated/bytes.bin", new Uint8Array([1, 2, 3]));
      } }] };
    `);
    const first = await buildExtension(dir);
    expect(await Bun.file(join(first.outDir, "generated", "hello.txt")).text()).toBe("hello from production");
    expect([...(await Bun.file(join(first.outDir, "generated", "bytes.bin")).bytes())]).toEqual([1, 2, 3]);
    expect(first.outputs.some((p) => p.endsWith(join("generated", "hello.txt")))).toBe(true);
    // The build folder is replaced on each build; the file is written again.
    await rm(join(first.outDir, "generated"), { recursive: true });
    const second = await buildExtension(dir);
    expect(existsSync(join(second.outDir, "generated", "hello.txt"))).toBe(true);
  });

  test("a module can change the manifest in build:manifestGenerated, before the project's own hook", async () => {
    const dir = await project(`
      import { addHook } from ${JSON.stringify(join(SRC, "modules"))};
      export default {
        hooks: { "build:manifestGenerated": (m) => { m.description = m.description + " + user"; } },
        modules: [{ name: "m", setup(config) { addHook(config, "build:manifestGenerated", (m) => { m.description = "module"; }); } }],
      };
    `);
    const built = await buildExtension(dir);
    expect(JSON.parse(await Bun.file(built.manifestPath).text()).description).toBe("module + user");
  });

  test("build:publicAssets and build:manifestGenerated both see the folder being written, not the final one", async () => {
    const dir = await project(`
      export default { hooks: {
        "build:publicAssets": (ctx) => { globalThis.__seen = [...(globalThis.__seen ?? []), "assets:" + ctx.config.outDir]; },
        "build:manifestGenerated": (m, config, ctx) => { globalThis.__seen = [...globalThis.__seen, "manifest:" + ctx.config.outDir, "config:" + config.outDir]; },
      } };
    `);
    const g = globalThis as { __seen?: string[] };
    g.__seen = [];
    const built = await buildExtension(dir);
    expect(g.__seen).toHaveLength(3);
    for (const seen of g.__seen) {
      expect(seen).toContain("__extkit_stage_");
      expect(seen).not.toBe(built.outDir);
    }
    delete g.__seen;
  });

  test("a build with a broken module stops and says which one", async () => {
    const dir = await project(`export default { modules: [{ name: "broken", setup() { throw new Error("bad option"); } }] };`);
    await expect(buildExtension(dir)).rejects.toThrow(/Module "broken" failed during setup: bad option/);
  });
});
