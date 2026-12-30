import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildExtension, loadConfig } from "../src";
import { migrateWxtProject } from "../src/migrate/wxt-migrate";
import { mapWxtModules, renderModules } from "../src/compat/wxt-modules";

const TMP = join(import.meta.dir, ".tmp-wxt-modules");
let n = 0;

const RED = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

async function wxtProject(config: string, files: Record<string, string | Uint8Array> = {}, deps = true): Promise<string> {
  const dir = join(TMP, `p${n++}`);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(dir, "package.json"),
    JSON.stringify({ name: "wxt-mod", version: "1.0.0", ...(deps ? { dependencies: { extkitjs: "*" } } : {}) }),
  );
  await Bun.write(join(dir, "entrypoints", "background.ts"), `export default defineBackground(() => {});\n`);
  await Bun.write(join(dir, "wxt.config.ts"), config);
  for (const [rel, data] of Object.entries(files)) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await Bun.write(join(dir, rel), data);
  }
  return dir;
}

describe("mapWxtModules", () => {
  test("auto-icons: options move over, paths move from srcDir to the project", () => {
    const { modules, warnings } = mapWxtModules(
      {
        modules: ["@wxt-dev/auto-icons"],
        srcDir: "src",
        autoIcons: { enabled: false, baseIconPath: "images/logo.png", sizes: [16, 24], developmentIndicator: false },
      },
      undefined,
    );
    expect(warnings).toEqual([]);
    expect(modules).toHaveLength(1);
    expect(modules[0]!.entry).toBe("extkitjs/modules/auto-icons");
    expect(modules[0]!.options).toEqual({
      enabled: false,
      baseIconPath: "src/images/logo.png",
      sizes: [16, 24],
      grayscaleOnDevelopment: false,
    });
    expect(modules[0]!.create().name).toBe("extkitjs/modules/auto-icons");
  });

  test("auto-icons: with a srcDir and no path, the default image is under srcDir; without either, nothing is set", () => {
    expect(mapWxtModules({ modules: ["@wxt-dev/auto-icons"], srcDir: "src" }, undefined).modules[0]!.options).toEqual({
      baseIconPath: "src/assets/icon.png",
    });
    expect(mapWxtModules({ modules: ["@wxt-dev/auto-icons"] }, undefined).modules[0]!.options).toEqual({});
  });

  test("auto-icons: the overlay indicator warns, and is replaced by gray", () => {
    const r = mapWxtModules({ modules: ["@wxt-dev/auto-icons"], autoIcons: { developmentIndicator: "overlay" } }, undefined);
    expect(r.warnings.join("\n")).toContain("overlay");
    expect(r.modules[0]!.options).toEqual({});
  });

  test("i18n: needs a default_locale, and takes the locales folder from srcDir or the option", () => {
    const none = mapWxtModules({ modules: ["@wxt-dev/i18n/module"] }, undefined);
    expect(none.modules).toEqual([]);
    expect(none.warnings.join("\n")).toContain("default_locale");

    const dflt = mapWxtModules({ modules: ["@wxt-dev/i18n/module"], srcDir: "src" }, "pt-BR");
    expect(dflt.modules[0]!.options).toEqual({ defaultLocale: "pt-BR", localesDir: "src/locales" });
    expect(dflt.modules[0]!.entry).toBe("extkitjs/modules/i18n");
    expect(dflt.warnings.join("\n")).toContain("nested keys");

    const custom = mapWxtModules({ modules: ["@wxt-dev/i18n"], i18n: { localesDir: "/abs/l" } }, "en");
    expect(custom.modules[0]!.options).toEqual({ defaultLocale: "en", localesDir: "/abs/l" });
  });

  test("analytics, unknown and non-string modules each say what to do; framework modules are silent", () => {
    const r = mapWxtModules(
      {
        modules: ["@wxt-dev/analytics/module", "wxt-module-foo", () => {}, "@wxt-dev/module-react", "@wxt-dev/unocss"],
      },
      "en",
    );
    expect(r.modules).toEqual([]);
    expect(r.warnings).toHaveLength(3);
    expect(r.warnings[0]).toContain("analyticsModule");
    expect(r.warnings[1]).toContain('"wxt-module-foo"');
    expect(r.warnings[2]).toContain("function or object");
    expect(r.warnings.join("\n")).not.toContain("module-react");
  });

  test("a module listed twice, as a package and as its /module entry, is added once; no modules is fine", () => {
    const r = mapWxtModules({ modules: ["@wxt-dev/auto-icons", "@wxt-dev/auto-icons/module"] }, undefined);
    expect(r.modules).toHaveLength(1);
    expect(mapWxtModules({}, undefined)).toEqual({ modules: [], warnings: [] });
    expect(mapWxtModules({ modules: "x" }, undefined).modules).toEqual([]);
  });

  test("renderModules writes the imports and the call list", () => {
    const { modules } = mapWxtModules(
      { modules: ["@wxt-dev/auto-icons", "@wxt-dev/i18n"], autoIcons: { sizes: [16] } },
      "en",
    );
    const out = renderModules(modules);
    expect(out.imports).toBe(
      'import autoIcons from "extkitjs/modules/auto-icons";\nimport i18nModule from "extkitjs/modules/i18n";',
    );
    expect(out.expression).toBe('[autoIcons({"sizes":[16]}), i18nModule({"defaultLocale":"en","localesDir":"locales"})]');
    expect(renderModules([])).toEqual({ imports: "", expression: "[]" });
    expect(renderModules(mapWxtModules({ modules: ["@wxt-dev/auto-icons"] }, undefined).modules).expression).toBe("[autoIcons()]");
  });
});

describe("WXT project with modules", () => {
  const config = `export default {
  modules: ["@wxt-dev/auto-icons", "@wxt-dev/i18n/module", "@wxt-dev/analytics/module"],
  autoIcons: { sizes: [16, 32] },
  manifest: { name: "Mod", version: "1.0.0", default_locale: "en" },
};\n`;
  const files = {
    "assets/icon.png": RED,
    "locales/en.yml": "title: Hello\n",
    "locales/pt-BR.yml": "title: Olá\n",
  };

  test("migrate writes the modules into extkit.config.ts, and warns about analytics", async () => {
    const dir = await wxtProject(config, files);
    const res = await migrateWxtProject(dir);
    const text = await readFile(join(dir, "extkit.config.ts"), "utf8");
    expect(text).toContain('import autoIcons from "extkitjs/modules/auto-icons";');
    expect(text).toContain('import i18nModule from "extkitjs/modules/i18n";');
    expect(text).toContain('modules: [autoIcons({"sizes":[16,32]}), i18nModule({"defaultLocale":"en","localesDir":"locales"})],');
    expect(text.indexOf("import { defineConfig")).toBeLessThan(text.indexOf("import autoIcons"));
    expect(res.warnings.some((w) => w.includes("analyticsModule"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("nested keys"))).toBe(true);
  });

  test("dry run reports the same warnings and writes nothing", async () => {
    const dir = await wxtProject(config, files);
    const res = await migrateWxtProject(dir, { dryRun: true });
    expect(existsSync(join(dir, "extkit.config.ts"))).toBe(false);
    expect(res.warnings.some((w) => w.includes("analyticsModule"))).toBe(true);
  });

  test("without extkitjs installed the modules are not written, and the warning says to install it", async () => {
    const dir = await wxtProject(config, files, false);
    const res = await migrateWxtProject(dir);
    const text = await readFile(join(dir, "extkit.config.ts"), "utf8");
    expect(text).not.toContain("extkitjs/modules");
    expect(res.warnings.some((w) => w.includes("Install extkitjs"))).toBe(true);
  });

  test("a WXT config with no modules migrates exactly as before", async () => {
    const dir = await wxtProject(`export default { manifest: { name: "X", version: "1.0.0" } };\n`);
    const res = await migrateWxtProject(dir);
    const text = await readFile(join(dir, "extkit.config.ts"), "utf8");
    expect(text).not.toContain("modules");
    expect(res.warnings.filter((w) => w.includes("module"))).toEqual([]);
  });

  test("a project that still has only wxt.config.ts builds with the mapped modules", async () => {
    const dir = await wxtProject(config, files);
    const cfg = await loadConfig(dir);
    expect(cfg.manifest.default_locale).toBe("en");
    const res = await buildExtension(dir);
    const out = res.outDir;
    expect(JSON.parse(await readFile(join(out, "_locales", "pt_BR", "messages.json"), "utf8")).title.message).toBe("Olá");
    expect(existsSync(join(out, "icons", "16.png"))).toBe(true);
    expect(existsSync(join(out, "icons", "32.png"))).toBe(true);
    const manifest = JSON.parse(await readFile(join(out, "manifest.json"), "utf8"));
    expect(Object.keys(manifest.icons)).toEqual(["16", "32"]);
    expect(manifest.default_locale).toBe("en");
  });
});

// Found by the case studies (bench/case-study.ts): the WXT and CRXJS Solid starters failed to build after migrating.
describe("Solid projects and a root-level public folder", () => {
  const solidPkg = (extra: Record<string, string> = {}) =>
    JSON.stringify({ name: "s", version: "1.0.0", dependencies: { "solid-js": "^1.9.0" }, devDependencies: { typescript: "^5.0.0", ...extra } });

  test("migrating a Solid project adds the Babel packages it needs, once, and leaves ones it has", async () => {
    const { ensureSolidToolchain } = await import("../src/migrate/migrate-package");
    const dir = join(TMP, `solid${n++}`);
    await mkdir(dir, { recursive: true });
    await Bun.write(join(dir, "package.json"), solidPkg({ "babel-preset-solid": "^1.8.0" }));
    expect((await ensureSolidToolchain(dir, true))?.description).toContain("@babel/core, @babel/preset-typescript");
    expect(JSON.parse(await readFile(join(dir, "package.json"), "utf8")).devDependencies["@babel/core"]).toBeUndefined();

    expect(await ensureSolidToolchain(dir, false)).toBeDefined();
    const dev = JSON.parse(await readFile(join(dir, "package.json"), "utf8")).devDependencies;
    expect(dev["@babel/core"]).toMatch(/^\^7/);
    expect(dev["@babel/preset-typescript"]).toMatch(/^\^7/);
    expect(dev["babel-preset-solid"]).toBe("^1.8.0");
    expect(Object.keys(dev)).toEqual([...Object.keys(dev)].sort((a, b) => a.localeCompare(b)));
    expect(await ensureSolidToolchain(dir, false)).toBeUndefined();
  });

  test("no Solid, no change; without TypeScript the TypeScript preset is not added", async () => {
    const { ensureSolidToolchain } = await import("../src/migrate/migrate-package");
    const plain = join(TMP, `solid${n++}`);
    await mkdir(plain, { recursive: true });
    await Bun.write(join(plain, "package.json"), JSON.stringify({ name: "r", dependencies: { react: "^19" } }));
    expect(await ensureSolidToolchain(plain, false)).toBeUndefined();
    expect(await ensureSolidToolchain(join(TMP, "missing"), false)).toBeUndefined();

    const js = join(TMP, `solid${n++}`);
    await mkdir(js, { recursive: true });
    await Bun.write(join(js, "package.json"), JSON.stringify({ name: "j", dependencies: { "solid-js": "^1.9.0" } }));
    expect((await ensureSolidToolchain(js, true))?.description).not.toContain("preset-typescript");
  });

  test("the WXT migration includes it", async () => {
    const dir = await wxtProject(`export default { manifest: { name: "S", version: "1.0.0" } };\n`);
    await Bun.write(join(dir, "package.json"), solidPkg({ "@wxt-dev/module-solid": "^1.1.0", wxt: "^0.21.0" }));
    const res = await migrateWxtProject(dir);
    expect(res.actions.some((a) => a.description.includes("babel-preset-solid"))).toBe(true);
  });

  test("Solid is compiled with its own preset when the project has it installed, and not otherwise", async () => {
    const { loadAutoFrameworkPlugins } = await import("../src/frameworks");
    const dir = join(TMP, `solid${n++}`);
    for (const p of ["solid-js", "babel-preset-solid", "@babel/core"]) {
      await mkdir(join(dir, "node_modules", p), { recursive: true });
      await Bun.write(join(dir, "node_modules", p, "package.json"), JSON.stringify({ name: p, version: "1.0.0", main: "index.js" }));
      await Bun.write(join(dir, "node_modules", p, "index.js"), "module.exports = {};\n");
    }
    expect(loadAutoFrameworkPlugins(dir).map((p) => p.name)).toContain("extkit-solid");
    expect(loadAutoFrameworkPlugins(dir, [{ name: "extkit-solid", setup() {} }]).map((p) => p.name)).not.toContain("extkit-solid");
    await rm(join(dir, "node_modules", "babel-preset-solid"), { recursive: true });
    expect(loadAutoFrameworkPlugins(dir).map((p) => p.name)).not.toContain("extkit-solid");
  });

  test("manifest icons come from public/icon/ even when srcDir is src and public/ sits beside it", async () => {
    const dir = await wxtProject(`export default { srcDir: "src", manifest: { name: "I", version: "1.0.0" } };\n`, {
      "public/icon/16.png": RED,
      "public/icon/48.png": RED,
    });
    await mkdir(join(dir, "src"), { recursive: true });
    await Bun.write(join(dir, "src", "entrypoints", "background.ts"), "export default defineBackground(() => {});\n");
    const res = await buildExtension(dir);
    const manifest = JSON.parse(await readFile(join(res.outDir, "manifest.json"), "utf8"));
    expect(manifest.icons).toEqual({ "16": "icon/16.png", "48": "icon/48.png" });
    expect(existsSync(join(res.outDir, "icon", "16.png"))).toBe(true);
  });
});
