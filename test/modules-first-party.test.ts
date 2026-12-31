import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildExtension } from "../src";
import { analyticsModule, validateProviders } from "../src/modules/analytics";
import { autoIcons, normalizeIconSizes } from "../src/modules/auto-icons";
import { compileLocales, flattenMessages, i18nModule, toChromeLocale } from "../src/modules/i18n";
import { runModules } from "../src/modules";
import type { ResolvedExtkitConfig } from "../src/types";

const TMP = join(import.meta.dir, ".tmp-modules-first-party");
const SRC = join(import.meta.dir, "..", "src");
let n = 0;

// A 1x1 red PNG.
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

async function project(config: string, files: Record<string, string | Uint8Array> = {}, entry = `console.log("bg");\n`): Promise<string> {
  const dir = join(TMP, `p${n++}`);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "fp-test", version: "1.0.0" }));
  await Bun.write(join(dir, "entrypoints", "background.ts"), entry);
  await Bun.write(join(dir, "extkit.config.ts"), config);
  for (const [rel, data] of Object.entries(files)) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await Bun.write(join(dir, rel), data);
  }
  return dir;
}
const imp = (name: string, mod: string) => `import ${name} from ${JSON.stringify(join(SRC, "modules", mod))};`;
const fake = (over: Partial<ResolvedExtkitConfig> = {}) =>
  ({ mode: "production", rootDir: TMP, manifestVersion: 3, manifest: {}, plugins: [], hooks: {}, alias: {}, ...over }) as unknown as ResolvedExtkitConfig;
const failure = async (p: Promise<unknown>) => (await p.then(() => undefined, (e: unknown) => e as Error))?.message ?? "";
const dims = async (file: string) => {
  const m = await new (Bun as unknown as { Image: new (b: Uint8Array) => { metadata(): Promise<{ width: number; height: number }> } }).Image(
    await Bun.file(file).bytes(),
  ).metadata();
  return [m.width, m.height];
};

describe("auto-icons", () => {
  test("sizes are validated, sorted and de-duplicated", () => {
    expect(normalizeIconSizes(undefined)).toEqual([16, 32, 48, 96, 128]);
    expect(normalizeIconSizes([48, 16, 48])).toEqual([16, 48]);
    for (const bad of [[], [0], [1.5], [2000], ["16" as unknown as number], [NaN]]) {
      expect(() => normalizeIconSizes(bad), JSON.stringify(bad)).toThrow();
    }
  });

  test("a missing or unsupported base icon stops with a message", async () => {
    const dir = await project(`export default {};`, { "assets/logo.svg": "<svg/>" });
    const run = (o: object) => failure(runModules(fake({ rootDir: dir }), [autoIcons(o)]));
    expect(await run({})).toMatch(/Base icon not found: .*assets[\\/]icon\.png/);
    expect(await run({ baseIconPath: "assets/logo.svg" })).toMatch(/SVG cannot be rasterized/);
    expect(await run({ baseIconPath: "assets/logo.svg", enabled: false })).toBe("");
  });

  test("builds icons of each size, points the manifest and the toolbar button at them", async () => {
    const dir = await project(
      `${imp("autoIcons", "auto-icons")} export default { manifest: { action: { default_title: "Hi" } }, modules: [autoIcons({ sizes: [32, 16] })] };`,
      { "assets/icon.png": RED },
    );
    const built = await buildExtension(dir);
    for (const size of [16, 32]) expect(await dims(join(built.outDir, "icons", `${size}.png`))).toEqual([size, size]);
    const manifest = JSON.parse(await Bun.file(built.manifestPath).text());
    expect(manifest.icons).toEqual({ "16": "icons/16.png", "32": "icons/32.png" });
    expect(manifest.action).toEqual({ default_title: "Hi", default_icon: { "16": "icons/16.png", "32": "icons/32.png" } });
    expect(built.outputs.some((p) => p.endsWith(join("icons", "32.png")))).toBe(true);
  });

  test("a custom base icon is used, and icons the project sets itself are kept", async () => {
    const dir = await project(
      `${imp("autoIcons", "auto-icons")} export default { manifest: { icons: { "16": "mine.png" }, action: { default_icon: "mine.png" } }, modules: [autoIcons({ baseIconPath: "brand/logo.png", sizes: [16] })] };`,
      { "brand/logo.png": RED, "public/mine.png": RED },
    );
    const built = await buildExtension(dir);
    const manifest = JSON.parse(await Bun.file(built.manifestPath).text());
    expect(manifest.icons).toEqual({ "16": "mine.png" });
    expect(manifest.action.default_icon).toBe("mine.png");
    expect(existsSync(join(built.outDir, "icons", "16.png"))).toBe(true);
  });

  test("a toolbar icon the project sets is kept even when the project sets no manifest icons", async () => {
    const dir = await project(
      `${imp("autoIcons", "auto-icons")} export default { manifest: { action: { default_icon: "mine.png" } }, modules: [autoIcons({ sizes: [16] })] };`,
      { "assets/icon.png": RED, "public/mine.png": RED },
    );
    const manifest = JSON.parse(await Bun.file((await buildExtension(dir)).manifestPath).text());
    expect(manifest.icons).toEqual({ "16": "icons/16.png" });
    expect(manifest.action.default_icon).toBe("mine.png");
  });

  test("development builds are gray by default, and grayscaleOnDevelopment: false keeps the colours", async () => {
    const make = (opts: string) =>
      project(`${imp("autoIcons", "auto-icons")} export default { modules: [autoIcons({ sizes: [16], ${opts} })] };`, { "assets/icon.png": RED });
    const bytes = async (dir: string, dev: boolean) => {
      const out = await buildExtension(dir, dev ? { devReloadPort: 41999 } : {});
      return Buffer.from(await Bun.file(join(out.outDir, "icons", "16.png")).bytes());
    };
    const normal = await make("");
    const production = await bytes(normal, false);
    const development = await bytes(normal, true);
    expect(development.equals(production)).toBe(false);
    const colour = await make("grayscaleOnDevelopment: false");
    expect((await bytes(colour, true)).equals(production)).toBe(true);
    // The same project builds the same icon twice.
    expect((await bytes(normal, false)).equals(production)).toBe(true);
  });
});

describe("analytics module", () => {
  const umami = { provider: "umami" as const, websiteId: "site-1" };

  test("providers are validated, and a message never repeats a key or secret", () => {
    expect(() => validateProviders(undefined)).toThrow(/at least one provider/);
    expect(() => validateProviders([])).toThrow(/at least one provider/);
    expect(() => validateProviders([{ provider: "custom", send() {} }])).toThrow(/custom provider.*cannot be written into the build/);
    expect(() => validateProviders([{ provider: "nope" }])).toThrow(/must be one of ga4, posthog, umami, moderok/);
    expect(() => validateProviders([null])).toThrow(/must be one of/);
    expect(() => validateProviders([{ provider: "ga4", measurementId: "G-1" }])).toThrow(/providers\[0\] \(ga4\) needs `apiSecret`/);
    expect(() => validateProviders([{ provider: "posthog", apiKey: "  " }])).toThrow(/needs `apiKey`/);
    const secret = "SUPER-SECRET-VALUE";
    const msg = (() => {
      try {
        validateProviders([{ provider: "ga4", measurementId: "", apiSecret: secret }]);
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    })();
    expect(msg).toContain("measurementId");
    expect(msg).not.toContain(secret);
    expect(validateProviders([umami])).toEqual([umami]);
  });

  test("storage permission is added once, and the project's own permissions are kept", async () => {
    const c = fake({ manifest: { permissions: ["tabs", "storage"] } });
    await runModules(c, [analyticsModule({ providers: [umami] })]);
    expect(c.manifest.permissions).toEqual(["tabs", "storage"]);
    expect(c.manifest.host_permissions).toBeUndefined();
  });

  test("host permissions are opt-in: MV3 uses host_permissions, MV2 puts them in permissions", async () => {
    const providers = [{ provider: "ga4" as const, measurementId: "G-1", apiSecret: "s" }, { provider: "posthog" as const, apiKey: "k", host: "https://eu.i.posthog.com/" }, umami];
    const mv3 = fake();
    await runModules(mv3, [analyticsModule({ providers, hostPermissions: true })]);
    expect(mv3.manifest.host_permissions).toEqual(["https://www.google-analytics.com/*", "https://eu.i.posthog.com/*", "https://cloud.umami.is/*"]);
    expect(mv3.manifest.permissions).toEqual(["storage"]);
    const mv2 = fake({ manifestVersion: 2 });
    await runModules(mv2, [analyticsModule({ providers, hostPermissions: true })]);
    expect(mv2.manifest.permissions).toEqual(["storage", "https://www.google-analytics.com/*", "https://eu.i.posthog.com/*", "https://cloud.umami.is/*"]);
    expect(mv2.manifest.host_permissions).toBeUndefined();
    await expect(runModules(fake(), [analyticsModule({ providers: [{ provider: "umami", websiteId: "x", host: "not a url" }], hostPermissions: true })])).rejects.toThrow(/not a valid URL/);
  });

  test("the baked config is on in production and off in development unless enabledInDevelopment", async () => {
    const baked = async (mode: "production" | "development", extra: object = {}) => {
      const c = fake({ mode });
      await runModules(c, [analyticsModule({ providers: [umami], ...extra })]);
      return JSON.parse(c.define!.__EXTKIT_ANALYTICS__ as string);
    };
    expect(await baked("production")).toEqual({ providers: [umami], enabled: true });
    expect((await baked("development")).enabled).toBe(false);
    expect((await baked("development", { enabledInDevelopment: true })).enabled).toBe(true);
    expect((await baked("production", { enabled: false })).enabled).toBe(false);
    expect((await baked("production", { debug: true })).debug).toBe(true);
  });

  test("the shared analytics client starts configured from the build's define", async () => {
    const out = join(TMP, "client-bundle");
    const config = JSON.stringify({ providers: [umami], enabled: true });
    const built = await Bun.build({
      entrypoints: [join(SRC, "analytics.ts")],
      outdir: out,
      target: "bun",
      define: { __EXTKIT_ANALYTICS__: config },
    });
    expect(built.success).toBe(true);
    const sent: string[] = [];
    const mod = (await import(join(out, "analytics.js"))) as typeof import("../src/analytics");
    expect(mod.analytics.isEnabled()).toBe(true);
    mod.analytics.configure({ fetch: (async (url: string) => (sent.push(String(url)), new Response("ok"))) as unknown as typeof fetch });
    await mod.analytics.track("hello");
    expect(sent).toEqual(["https://cloud.umami.is/api/send"]);

    // Built without the module there is no provider: nothing is sent.
    const plain = await Bun.build({ entrypoints: [join(SRC, "analytics.ts")], outdir: join(TMP, "plain-bundle"), target: "bun" });
    expect(plain.success).toBe(true);
    const plainMod = (await import(join(TMP, "plain-bundle", "analytics.js"))) as typeof import("../src/analytics");
    const none: string[] = [];
    plainMod.analytics.configure({ fetch: (async (url: string) => (none.push(String(url)), new Response("ok"))) as unknown as typeof fetch });
    await plainMod.analytics.track("hello");
    expect(none).toEqual([]);
  });

  test("a real build bakes the providers into an entrypoint that imports the client, and adds storage", async () => {
    const dir = await project(
      `${imp("analyticsModule", "analytics")} export default { modules: [analyticsModule({ providers: [{ provider: "umami", websiteId: "site-42" }] })] };`,
      {},
      `import { analytics } from ${JSON.stringify(join(SRC, "analytics"))};\nanalytics.track("started");\n`,
    );
    const built = await buildExtension(dir);
    const code = await Bun.file(join(built.outDir, "background.js")).text();
    expect(code).toContain("site-42");
    expect(JSON.parse(await Bun.file(built.manifestPath).text()).permissions).toContain("storage");
    const dev = await buildExtension(dir, { devReloadPort: 41998 });
    expect(await Bun.file(join(dev.outDir, "background.js")).text()).toMatch(/enabled:\s*false|"enabled":\s*false/);
  });
});

describe("i18n module", () => {
  async function locales(files: Record<string, string>) {
    const dir = join(TMP, `loc${n++}`);
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) await Bun.write(join(dir, name), text);
    return dir;
  }

  test("nested keys are joined with _, a {message, description, placeholders} object is kept whole", () => {
    expect(
      flattenMessages(
        {
          title: "Hello",
          popup: { greeting: "Hi $NAME$", save: { message: "Save", description: "Button" }, deep: { er: "x" } },
          count: { message: "$n$ items", placeholders: { n: { content: "$1", example: "3" } } },
        },
        "en.yml",
      ),
    ).toEqual({
      title: { message: "Hello" },
      popup_greeting: { message: "Hi $NAME$" },
      popup_save: { message: "Save", description: "Button" },
      popup_deep_er: { message: "x" },
      count: { message: "$n$ items", placeholders: { n: { content: "$1", example: "3" } } },
    });
  });

  test("bad trees name the file and the key", () => {
    expect(() => flattenMessages("text", "en.yml")).toThrow(/en\.yml: the top level must be an object/);
    expect(() => flattenMessages({ "a-b": "x" }, "en.yml")).toThrow(/en\.yml: "a-b" is not a valid message name/);
    expect(() => flattenMessages({ a: { b: "x" }, a_b: "y" }, "en.yml")).toThrow(/"a_b" is defined twice/);
    expect(() => flattenMessages({ a: 5 }, "en.yml")).toThrow(/"a" must be text or an object, not number/);
    expect(() => flattenMessages({ a: ["x"] }, "en.yml")).toThrow(/"a" must be text or an object, not a list/);
    expect(() => flattenMessages({ a: { message: "m", colour: "red", size: 1 } }, "en.yml")).toThrow(/"a" has unknown fields colour, size/);
    expect(() => flattenMessages({ a: { message: "m", colour: "red" } }, "en.yml")).toThrow(/unknown field colour\./);
  });

  test("language files in YAML, JSON5 and JSON are read; pt-BR becomes pt_BR", async () => {
    const dir = await locales({
      "en.yml": "title: Hello\npopup:\n  save: Save\n",
      "de.json5": "{ title: 'Hallo', popup: { save: 'Speichern', }, }",
      "pt-BR.json": JSON.stringify({ title: "Olá", popup: { save: "Salvar" } }),
      "notes.txt": "ignored",
    });
    const { locales: out, warnings } = compileLocales(dir, "en");
    expect(Object.keys(out).sort()).toEqual(["de", "en", "pt_BR"]);
    expect(out.de).toEqual({ title: { message: "Hallo" }, popup_save: { message: "Speichern" } });
    expect(out.pt_BR!.title).toEqual({ message: "Olá" });
    expect(warnings).toEqual([]);
    expect(toChromeLocale("zh-Hans-CN")).toBe("zh_Hans_CN");
  });

  test("a language that lacks keys, or has extra ones, is warned about; warnMissing: false silences it", async () => {
    const dir = await locales({ "en.json": '{"a":"1","b":"2","c":"3"}', "de.json": '{"a":"x","z":"y"}' });
    expect(compileLocales(dir, "en").warnings).toEqual([
      "de.json is missing 2 messages: b, c",
      "de.json has 1 message the default language lacks: z",
    ]);
    expect(compileLocales(dir, "en", false).warnings).toEqual([]);
  });

  test("errors: no folder, no default language, bad code, two files for one language, unreadable file", async () => {
    expect(() => compileLocales(join(TMP, "nowhere"), "en")).toThrow(/Locales folder not found/);
    const noDefault = await locales({ "de.json": "{}" });
    expect(() => compileLocales(noDefault, "en")).toThrow(/No file for the default language "en".*found: de/);
    const emptyDir = await locales({});
    expect(() => compileLocales(emptyDir, "en")).toThrow(/found: none/);
    const badCode = await locales({ "english.json": "{}", "en.json": "{}" });
    expect(() => compileLocales(badCode, "en")).toThrow(/"english" is not a language code/);
    const both = await locales({ "en.json": "{}", "en.yml": "a: b" });
    expect(() => compileLocales(both, "en")).toThrow(/en\.yml and en\.json are both the language "en"/);
    const broken = await locales({ "en.json": "{ nope" });
    expect(() => compileLocales(broken, "en")).toThrow(/^en\.json: /);
    const dashes = await locales({ "pt-BR.json": "{}", "pt_BR.json": "{}", "en.json": "{}" });
    expect(() => compileLocales(dashes, "en")).toThrow(/both the language "pt_BR"/);
  });

  test("a build writes _locales for every language and sets default_locale; edits show up on the next build", async () => {
    const dir = await project(`${imp("i18nModule", "i18n")} export default { modules: [i18nModule({ defaultLocale: "en" })] };`, {
      "locales/en.yml": "name: Demo\npopup:\n  save: Save\n",
      "locales/pt-BR.yml": "name: Demonstração\npopup:\n  save: Salvar\n",
    });
    const built = await buildExtension(dir);
    expect(JSON.parse(await Bun.file(join(built.outDir, "_locales", "en", "messages.json")).text())).toEqual({
      name: { message: "Demo" },
      popup_save: { message: "Save" },
    });
    expect(JSON.parse(await Bun.file(join(built.outDir, "_locales", "pt_BR", "messages.json")).text()).popup_save).toEqual({ message: "Salvar" });
    expect(JSON.parse(await Bun.file(built.manifestPath).text()).default_locale).toBe("en");
    expect(built.outputs.some((p) => p.endsWith(join("_locales", "pt_BR", "messages.json")))).toBe(true);
    await Bun.write(join(dir, "locales", "en.yml"), "name: Renamed\npopup:\n  save: Save\n");
    const again = await buildExtension(dir);
    expect(JSON.parse(await Bun.file(join(again.outDir, "_locales", "en", "messages.json")).text()).name).toEqual({ message: "Renamed" });
  });

  test("the default language is the one named, even when it is not English", async () => {
    const dir = await project(`${imp("i18nModule", "i18n")} export default { modules: [i18nModule({ defaultLocale: "de" })] };`, {
      "locales/en.json": '{"a":"one"}',
      "locales/de.json": '{"a":"eins"}',
    });
    expect(JSON.parse(await Bun.file((await buildExtension(dir)).manifestPath).text()).default_locale).toBe("de");
    const own = await project(
      `${imp("i18nModule", "i18n")} export default { manifest: { default_locale: "en" }, modules: [i18nModule({ defaultLocale: "de" })] };`,
      { "locales/en.json": '{"a":"one"}', "locales/de.json": '{"a":"eins"}' },
    );
    expect(JSON.parse(await Bun.file((await buildExtension(own)).manifestPath).text()).default_locale).toBe("en");
  });

  test("a mistake in a translation file stops the build and names the file and key", async () => {
    const dir = await project(`${imp("i18nModule", "i18n")} export default { modules: [i18nModule()] };`, { "locales/en.yml": "ok: fine\nbad-key: x\n" });
    expect(await failure(buildExtension(dir))).toMatch(/Module "extkitjs\/modules\/i18n" failed during setup: en\.yml: "bad-key" is not a valid message name/);
  });

  test("missing translations are reported at build time unless suppressWarnings is set", async () => {
    const warn = console.warn;
    const seen: string[] = [];
    console.warn = (...a: unknown[]) => void seen.push(a.join(" "));
    try {
      const files = { "en.json": '{"a":"1","b":"2"}', "fr.json": '{"a":"x"}' };
      const dir = await locales(files);
      await runModules(fake({ rootDir: dir }), [i18nModule({ localesDir: dir })]);
      expect(seen.some((s) => /i18n: fr\.json is missing 1 message: b/.test(s))).toBe(true);
      seen.length = 0;
      await runModules(fake({ rootDir: dir, suppressWarnings: true }), [i18nModule({ localesDir: dir })]);
      expect(seen).toEqual([]);
    } finally {
      console.warn = warn;
    }
  });
});

test("a GA4 provider prints one note that its secret ends up in the extension", () => {
  const warn = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    const ga4 = { provider: "ga4", measurementId: "G-1", apiSecret: "s" } as const;
    validateProviders([ga4]);
    const afterFirst = lines.length;
    validateProviders([ga4]);
    expect(lines.length).toBe(afterFirst); // once per run: an earlier test in this process may have shown it already
  } finally {
    console.warn = warn;
  }
  expect(lines.length).toBeLessThanOrEqual(1);
  if (lines[0]) expect(lines[0]).toContain("GA4 apiSecret");
});
