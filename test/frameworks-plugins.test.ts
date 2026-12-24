import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { solidPlugin, sveltePlugin, unocssPlugin, vuePlugin } from "../src/frameworks";

/**
 * The Vue and Svelte adapters turn a component into JavaScript with the project's own compiler. These tests use tiny
 * stand-ins for `@vue/compiler-sfc` and `svelte` (written into a temporary project's node_modules) so that what is checked
 * is the adapter: how it puts the compiler's output together, what it does with styles, and what it says when the
 * compiler is missing. The compilers themselves are covered by the template builds in CI.
 */
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function project(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-fw-plugin-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), "{}");
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await Bun.write(join(root, rel), text);
  }
  return root;
}

type Handler = (args: { path: string }) => unknown;
interface Registered {
  resolve: Array<{ filter: RegExp; cb: Handler }>;
  load: Array<{ filter: RegExp; namespace?: string | undefined; cb: Handler }>;
}
function register(plugin: { setup: (b: any) => void }): Registered {
  const reg: Registered = { resolve: [], load: [] };
  plugin.setup({
    onResolve: (o: { filter: RegExp }, cb: Handler) => reg.resolve.push({ filter: o.filter, cb }),
    onLoad: (o: { filter: RegExp; namespace?: string }, cb: Handler) => reg.load.push({ filter: o.filter, namespace: o.namespace, cb }),
  });
  return reg;
}
const loaderFor = (reg: Registered, path: string, namespace?: string) => {
  const hit = reg.load.find((l) => l.filter.test(path) && l.namespace === namespace);
  if (!hit) throw new Error(`no onLoad for ${path}`);
  return hit.cb as (args: { path: string }) => Promise<{ contents: string; loader: string }>;
};

describe("vuePlugin", () => {
  /** A `@vue/compiler-sfc` whose `parse` reads the "component" as a JSON descriptor and whose other functions are visible in the output. */
  const SFC = `
    export function parse(source) { return { descriptor: JSON.parse(source) }; }
    export function compileScript(d, o) { return { content: "export default { name: 'c', inline: " + o.inlineTemplate + " }", bindings: { x: 1 } }; }
    export function rewriteDefault(content, name) { return content.replace("export default", "const " + name + " ="); }
    export function compileTemplate(o) { return { code: "function render() { /* tpl:" + o.source + " scoped:" + o.scoped + " bindings:" + Boolean(o.compilerOptions) + " */ }" }; }
    export function compileStyle(o) {
      if (o.source.includes("BAD")) return { code: "", errors: [new Error("unexpected token"), "plain failure"] };
      return { code: "/*" + (o.scoped ? "scoped" : "plain") + (o.modules ? ",module" : "") + "*/ " + o.source, errors: [], modules: o.modules ? { box: "box_hash" } : undefined };
    }`;
  const withSfc = (extra = "") => ({
    "node_modules/@vue/compiler-sfc/package.json": JSON.stringify({ name: "@vue/compiler-sfc", type: "module", main: "index.js" }),
    "node_modules/@vue/compiler-sfc/index.js": SFC + extra,
  });
  const component = (d: object) => JSON.stringify(d);

  test("a component with script setup, a template and styles becomes one module with its CSS imported", async () => {
    const root = await project({
      ...withSfc(),
      "A.vue": component({
        scriptSetup: { content: "" },
        template: { content: "<p/>" },
        styles: [{ content: ".a{}", scoped: true }, { content: ".b{}", module: true }, { content: ".c{}" }],
      }),
    });
    const reg = register(vuePlugin(root));
    const out = await loaderFor(reg, "A.vue")({ path: join(root, "A.vue") });
    expect(out.loader).toBe("ts");
    // script setup with a template: the compiler inlines the template, so no separate render function is added
    expect(out.contents).toContain("const __sfc__ = { name: 'c', inline: true }");
    expect(out.contents).not.toContain("__sfc__.render = render");
    expect(out.contents).toContain(`__sfc__.__scopeId = "data-v-`);
    expect(out.contents).toContain(`__sfc__.__cssModules = {"$style":{"box":"box_hash"}}`);
    expect(out.contents).toContain("export default __sfc__;");
    // paths are written as JSON strings, so on Windows the backslashes are doubled
    const cssImport = JSON.parse(/import ("[^"]+\?vue-style\.css");/.exec(out.contents)?.[1] ?? "null");
    expect(cssImport).toBe(`${join(root, "A.vue")}?vue-style.css`);

    // the virtual stylesheet: scoped and module styles went through the compiler, the plain one is kept as written
    const resolved = reg.resolve[0]!.cb({ path: cssImport! }) as { path: string; namespace: string };
    expect(resolved).toEqual({ path: cssImport!, namespace: "extkit-vue-css" });
    const css = await loaderFor(reg, cssImport!, "extkit-vue-css")({ path: cssImport! });
    expect(css.loader).toBe("css");
    expect(css.contents).toBe("/*scoped*/ .a{}\n/*plain,module*/ .b{}\n.c{}");
  });

  test("a normal <script> with a template gets a separate render function, using the script's bindings", async () => {
    const root = await project({
      ...withSfc(),
      "B.vue": component({ script: { content: "" }, template: { content: "<i/>" }, styles: [{ content: ".s{}", scoped: true }] }),
    });
    const out = await loaderFor(register(vuePlugin(root)), "B.vue")({ path: join(root, "B.vue") });
    expect(out.contents).toContain("inline: false");
    expect(out.contents).toContain("tpl:<i/> scoped:true bindings:true");
    expect(out.contents).toContain("__sfc__.render = render;");
  });

  test("a component with only a template, and one with only styles, still build", async () => {
    const root = await project({
      ...withSfc(),
      "T.vue": component({ template: { content: "<b/>" } }),
      "S.vue": component({ styles: [{ content: ".only{}" }] }),
    });
    const reg = register(vuePlugin(root));
    const t = await loaderFor(reg, "T.vue")({ path: join(root, "T.vue") });
    expect(t.contents).toContain("const __sfc__: any = {};");
    expect(t.contents).toContain("tpl:<b/> scoped:false bindings:false");
    const s = await loaderFor(reg, "S.vue")({ path: join(root, "S.vue") });
    expect(s.contents).not.toContain("__scopeId");
    expect(s.contents).not.toContain("__cssModules");
    expect(s.contents).toContain("?vue-style.css");
  });

  test("a CSS module can be named, and without rewriteDefault the default export is replaced by hand", async () => {
    const root = await project({
      "node_modules/@vue/compiler-sfc/package.json": JSON.stringify({ name: "@vue/compiler-sfc", type: "module", main: "index.js" }),
      "node_modules/@vue/compiler-sfc/index.js": SFC.replace(/export function rewriteDefault[^\n]*\n/, ""),
      "N.vue": component({ script: { content: "" }, styles: [{ content: ".m{}", module: "classes" }] }),
    });
    const out = await loaderFor(register(vuePlugin(root)), "N.vue")({ path: join(root, "N.vue") });
    expect(out.contents).toContain(`__sfc__.__cssModules = {"classes":{"box":"box_hash"}}`);
    expect(out.contents).toContain("const __sfc__ = { name: 'c'");
  });

  test("style errors from the compiler stop the build and name the file", async () => {
    const root = await project({ ...withSfc(), "E.vue": component({ template: { content: "<p/>" }, styles: [{ content: "BAD", scoped: true }] }) });
    const load = loaderFor(register(vuePlugin(root)), "E.vue");
    await expect(load({ path: join(root, "E.vue") })).rejects.toThrow(/Vue style compile error in .*E\.vue: unexpected token; plain failure/);
  });

  test("without @vue/compiler-sfc installed the error says what to install", async () => {
    const root = await project({ "X.vue": component({ template: { content: "<p/>" } }) });
    await expect(loaderFor(register(vuePlugin(root)), "X.vue")({ path: join(root, "X.vue") })).rejects.toThrow("vuePlugin requires `@vue/compiler-sfc` to be installed.");
  });

  test("the compiler is found next to the component when the plugin was made for another folder", async () => {
    const root = await project({ ...withSfc(), "A.vue": component({ template: { content: "<p/>" } }) });
    const elsewhere = await project();
    const out = await loaderFor(register(vuePlugin(elsewhere)), "A.vue")({ path: join(root, "A.vue") });
    expect(out.contents).toContain("tpl:<p/>");
  });
});

describe("sveltePlugin", () => {
  const COMPILER = `
    export const VERSION = "1.2.3";
    export function compile(source, o) { globalThis.__fwCompiles = (globalThis.__fwCompiles ?? 0) + 1; return { js: { code: "// svelte " + o.generate + " " + o.css + "\\n" + source }, css: source.includes("STYLE") ? { code: ".svelte-x{}" } : null }; }
    export async function preprocess(source, pre) {
      const m = /<script lang="ts">([\\s\\S]*?)<\\/script>/.exec(source);
      if (!m) { pre.script({ content: "x", attributes: {} }); return { code: source }; }
      return { code: source.replace(m[1], pre.script({ content: m[1], attributes: { lang: "ts" } }).code) };
    }
    export function compileModule(source, o) { return { js: { code: "// module " + o.generate + "\\n" + source } }; }`;
  const withSvelte = (compiler = COMPILER) => ({
    "node_modules/svelte/package.json": JSON.stringify({ name: "svelte", type: "module", exports: { "./compiler": "./compiler.js" } }),
    "node_modules/svelte/compiler.js": compiler,
  });

  test("a component's TypeScript is stripped before compiling, and its CSS becomes a virtual import", async () => {
    const root = await project({
      ...withSvelte(),
      "C.svelte": `<script lang="ts">let n: number = 1;</script><p>STYLE</p>`,
    });
    const reg = register(sveltePlugin(root));
    const path = join(root, "C.svelte");
    const out = await loaderFor(reg, path)({ path });
    expect(out.loader).toBe("js");
    expect(out.contents).toContain(`import ${JSON.stringify(`${path}?svelte-style.css`)};`);
    expect(out.contents).toContain("// svelte client external");
    expect(out.contents).toContain("let n = 1;"); // the `: number` annotation is gone
    expect(out.contents).not.toContain(": number");

    const cssId = `${path}?svelte-style.css`;
    expect(reg.resolve[0]!.cb({ path: cssId })).toEqual({ path: cssId, namespace: "extkit-svelte-css" });
    expect((await loaderFor(reg, cssId, "extkit-svelte-css")({ path: cssId })).contents).toBe(".svelte-x{}");
    expect(existsSync(join(root, ".extkit", "cache", "svelte"))).toBe(true);
  });

  test("a component without a style block or TypeScript compiles to plain JavaScript with no CSS import", async () => {
    const root = await project({ ...withSvelte(), "P.svelte": "<p>hello</p>" });
    const path = join(root, "P.svelte");
    const out = await loaderFor(register(sveltePlugin(root)), path)({ path });
    expect(out.contents).toContain("<p>hello</p>");
    expect(out.contents).not.toContain("svelte-style.css");
  });

  test("the second build of an unchanged component is served from the cache, including its CSS", async () => {
    const root = await project({ ...withSvelte(), "C.svelte": `<p>STYLE</p>` });
    const path = join(root, "C.svelte");
    const counter = globalThis as { __fwCompiles?: number };
    const before = counter.__fwCompiles ?? 0;
    const first = await loaderFor(register(sveltePlugin(root)), path)({ path });
    expect(counter.__fwCompiles).toBe(before + 1);
    // a new plugin instance (a new build) finds the cache on disk and does not call the compiler again
    const second = await loaderFor(register(sveltePlugin(root)), path)({ path });
    expect(counter.__fwCompiles).toBe(before + 1);
    expect(second.contents).toBe(first.contents);
    expect(second.contents).toContain("svelte-style.css");
  });

  test("modules written with runes (.svelte.ts) are compiled, and TypeScript is stripped first", async () => {
    const root = await project({ ...withSvelte(), "state.svelte.ts": "export let count: number = $state(0);" });
    const path = join(root, "state.svelte.ts");
    const out = await loaderFor(register(sveltePlugin(root)), path)({ path });
    expect(out.contents).toContain("// module client");
    expect(out.contents).not.toContain(": number");
  });

  test("a .svelte.js module is passed through when the compiler is too old to have compileModule", async () => {
    const old = COMPILER.replace(/export function compileModule[^\n]*\n?/, "");
    const root = await project({ ...withSvelte(old), "old.svelte.js": "export const a = 1;" });
    const path = join(root, "old.svelte.js");
    const out = await loaderFor(register(sveltePlugin(root)), path)({ path });
    expect(out.contents).toBe("export const a = 1;");
  });

  test("without svelte installed, components and rune modules both say what to install", async () => {
    const root = await project({ "A.svelte": "<p/>", "m.svelte.ts": "export {}" });
    const reg = register(sveltePlugin(root));
    await expect(loaderFor(reg, join(root, "A.svelte"))({ path: join(root, "A.svelte") })).rejects.toThrow("sveltePlugin requires `svelte` to be installed.");
    await expect(loaderFor(register(sveltePlugin(root)), join(root, "m.svelte.ts"))({ path: join(root, "m.svelte.ts") })).rejects.toThrow("sveltePlugin requires `svelte` to be installed.");
  });
});

/** A package that exports what `body` says, as an ES module. */
const pkg = (name: string, body: string) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, type: "module", main: "index.js" }),
  [`node_modules/${name}/index.js`]: body,
});

describe("solidPlugin", () => {
  const BABEL = `export async function transformAsync(source, o) {
    if (source.includes("RETURN_NULL")) return null;
    return { code: "// presets:" + o.presets.length + " ts:" + o.presets.some((p) => Array.isArray(p) && p[1]?.isTSX) + "\\n" + source };
  }`;
  const babel = () => ({
    ...pkg("@babel/core", BABEL),
    ...pkg("babel-preset-solid", "export default function solid() {}"),
  });

  test("a .jsx file goes through Babel with the Solid preset only", async () => {
    const root = await project({ ...babel(), "a.jsx": "const a = <div/>;" });
    const out = await loaderFor(register(solidPlugin(root)), "a.jsx")({ path: join(root, "a.jsx") });
    expect(out.loader).toBe("js");
    expect(out.contents).toBe("// presets:1 ts:false\nconst a = <div/>;");
  });

  test("a .tsx file also gets the TypeScript preset, set up for JSX", async () => {
    const root = await project({ ...babel(), ...pkg("@babel/preset-typescript", "export default function ts() {}"), "a.tsx": "const a: number = 1;" });
    const out = await loaderFor(register(solidPlugin(root)), "a.tsx")({ path: join(root, "a.tsx") });
    expect(out.contents).toBe("// presets:2 ts:true\nconst a: number = 1;");
  });

  test("a .tsx file without the TypeScript preset says how to install it", async () => {
    const root = await project({ ...babel(), "a.tsx": "x" });
    await expect(loaderFor(register(solidPlugin(root)), "a.tsx")({ path: join(root, "a.tsx") })).rejects.toThrow(
      /needs \`@babel\/preset-typescript\` to compile .*a\.tsx.*bun add -d @babel\/preset-typescript/,
    );
  });

  test("when Babel returns nothing the source is used as it is", async () => {
    const root = await project({ ...babel(), "n.jsx": "RETURN_NULL" });
    expect((await loaderFor(register(solidPlugin(root)), "n.jsx")({ path: join(root, "n.jsx") })).contents).toBe("RETURN_NULL");
  });

  test("without Babel or the Solid preset the error names both", async () => {
    const none = await project({ "a.jsx": "x" });
    await expect(loaderFor(register(solidPlugin(none)), "a.jsx")({ path: join(none, "a.jsx") })).rejects.toThrow("solidPlugin requires `@babel/core` and `babel-preset-solid` to be installed.");
    const half = await project({ ...pkg("@babel/core", BABEL), "a.jsx": "x" });
    await expect(loaderFor(register(solidPlugin(half)), "a.jsx")({ path: join(half, "a.jsx") })).rejects.toThrow("babel-preset-solid");
  });
});

describe("unocssPlugin", () => {
  /** `createGenerator(config)` returns a generator whose CSS lists the config's presets and the `uno-*` classes found in the text. */
  const CORE = `export async function createGenerator(config) {
    return { async generate(text) {
      const classes = [...new Set(text.match(/uno-[a-z]+/g) ?? [])].sort();
      return { css: "/* presets:" + JSON.stringify(config.presets) + " */ " + classes.join(" ") };
    } };
  }`;

  test("uno.css is a virtual stylesheet built from the classes used in the project's source files", async () => {
    const root = await project({
      ...pkg("@unocss/core", CORE),
      "src/App.tsx": 'const a = "uno-red uno-blue";',
      "page.html": '<p class="uno-green">',
      "node_modules/dep/index.js": '"uno-fromnodemodules"',
      "dist/out.js": '"uno-fromdist"',
      ".extension/chrome-mv3/c.js": '"uno-fromoutput"',
      "test/t.ts": '"uno-fromtest"',
      "examples/e.ts": '"uno-fromexample"',
    });
    const reg = register(unocssPlugin(root));
    expect(reg.resolve[0]!.filter.test("uno.css")).toBe(true);
    expect(reg.resolve[0]!.filter.test("virtual:uno.css")).toBe(true);
    expect(reg.resolve[0]!.cb({ path: "uno.css" })).toEqual({ path: "virtual:uno.css", namespace: "extkit-unocss" });
    const out = await loaderFor(reg, "virtual:uno.css", "extkit-unocss")({ path: "virtual:uno.css" });
    expect(out.loader).toBe("css");
    expect(out.contents).toContain("uno-blue uno-green uno-red");
    for (const ignored of ["fromnodemodules", "fromdist", "fromoutput", "fromtest", "fromexample"]) expect(out.contents).not.toContain(ignored);
  });

  test("the project's uno.config is used, and its own presets replace the default preset", async () => {
    const root = await project({
      ...pkg("@unocss/core", CORE),
      ...pkg("@unocss/preset-uno", "export default function presetUno() { return 'default-preset'; }"),
      "uno.config.js": 'export default { presets: ["mine"] };',
      "a.ts": '"uno-x"',
    });
    const out = await loaderFor(register(unocssPlugin(root)), "virtual:uno.css", "extkit-unocss")({ path: "virtual:uno.css" });
    expect(out.contents).toContain('presets:["mine"]');
  });

  test("without a config, @unocss/preset-uno is used when it is installed", async () => {
    const root = await project({
      ...pkg("@unocss/core", CORE),
      ...pkg("@unocss/preset-uno", "export default function presetUno() { return 'default-preset'; }"),
      "a.ts": '"uno-x"',
    });
    const out = await loaderFor(register(unocssPlugin(root)), "virtual:uno.css", "extkit-unocss")({ path: "virtual:uno.css" });
    expect(out.contents).toContain('presets:["default-preset"]');
  });

  test("a config that cannot be loaded is ignored, and with no preset installed the generator gets none", async () => {
    const root = await project({ ...pkg("@unocss/core", CORE), "uno.config.js": 'throw new Error("broken config");', "a.ts": '"uno-x"' });
    const out = await loaderFor(register(unocssPlugin(root)), "virtual:uno.css", "extkit-unocss")({ path: "virtual:uno.css" });
    expect(out.contents).toContain("presets:undefined");
    expect(out.contents).toContain("uno-x");
  });

  test("without @unocss/core installed the error says what to install", async () => {
    const root = await project({ "a.ts": "x" });
    await expect(loaderFor(register(unocssPlugin(root)), "virtual:uno.css", "extkit-unocss")({ path: "virtual:uno.css" })).rejects.toThrow("unocssPlugin requires `@unocss/core` to be installed.");
  });
});
