import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  buildExtension,
  createExtensionTestContext,
  publishExtension,
  browser,
  vuePlugin,
  sveltePlugin,
  tailwindPlugin,
  createQueryImportsPlugin,
  fromVitePlugin,
  deduplicateSharedCssChunks,
  loadConfig,
  fromRollupPlugin,
  fromRolldownPlugin,
  fromEsbuildPlugin,
} from "../src";
import { compileTailwindStylesheet, loadAutoFrameworkPlugins } from "../src/frameworks";

const FIXTURE_DIR = join(import.meta.dir, "..", "examples", "chrome-mv3-basic");

// Minimal valid 1x1 red PNG (68 bytes) for testing Bun.Image resize pipeline
const ONE_BY_ONE_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

test("generates 16/32/48/128px icons via Bun.Image and respects cssInjectionMode: ui", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-icon-ui");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "assets"), { recursive: true });

  await Bun.write(join(tmpDir, "assets", "icon.png"), ONE_BY_ONE_PNG);
  await Bun.write(
    join(tmpDir, "entrypoints", "content.css"),
    ".badge { color: red; }\n",
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import "./content.css";
export default {
  matches: ["https://example.org/*"],
  cssInjectionMode: "ui",
  main() {},
};
`,
  );

  try {
    const result = await buildExtension(tmpDir);
    const manifest = await Bun.file(result.manifestPath).json();

    expect(manifest.icons).toEqual({
      "16": "icons/16.png",
      "32": "icons/32.png",
      "48": "icons/48.png",
      "64": "icons/64.png",
      "128": "icons/128.png",
    });
    for (const rel of Object.values(manifest.icons) as string[]) {
      expect(existsSync(join(result.outDir, rel))).toBe(true);
    }
    // cssInjectionMode: "ui" should NOT inject CSS into manifest.content_scripts
    expect(manifest.content_scripts[0].css).toBeUndefined();
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("framework plugins and Firefox AMO dry-run are ready", async () => {
  expect(vuePlugin().name).toBe("extkit-vue");
  expect(sveltePlugin().name).toBe("extkit-svelte");
  expect(tailwindPlugin().name).toBe("extkit-tailwind");

  // Self-contained: a dry-run only needs an archive that exists on disk.
  const tmpDir = join(import.meta.dir, ".tmp-amo-dry-run");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  const zipPath = join(tmpDir, "ext.zip");
  await Bun.write(zipPath, "PK-fake-archive");
  try {
    const amo = await publishExtension({
      target: "firefox",
      archivePath: zipPath,
      dryRun: true,
      firefox: { addonId: "ext@extkit", jwtIssuer: "iss", jwtSecret: "sec" },
    });
    expect(amo.status).toBe("validated");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("fromVitePlugin chains resolveId, load, and multiple transform hooks in Bun.build", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-vite-compat");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  await Bun.write(join(tmpDir, "data.txt"), "hello-vite");
  await Bun.write(join(tmpDir, "entry.ts"), `import val from "./data.txt";\nconsole.log(val);\n`);

  const plugin = fromVitePlugin([
    {
      name: "txt-to-js",
      transform(code, id) {
        if (id.endsWith(".txt")) {
          return { code: `export default ${JSON.stringify(code.trim())};` };
        }
        return undefined;
      },
    },
    {
      name: "uppercase-marker",
      transform(code, id) {
        if (id.endsWith(".txt")) {
          return { code: code.replace("hello-vite", "HELLO-VITE-CHAINED") };
        }
        return undefined;
      },
    },
  ]);

  try {
    const res = await Bun.build({
      entrypoints: [join(tmpDir, "entry.ts")],
      outdir: join(tmpDir, "out"),
      target: "browser",
      plugins: [plugin],
    });
    expect(res.success).toBe(true);
    const outCode = await res.outputs[0]!.text();
    expect(outCode).toContain("HELLO-VITE-CHAINED");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports ?url and ?worker query modifiers and fromVitePlugin enforce/configResolved", async () => {
  const { fromVitePlugin } = await import("../src/compat/vite-compat");
  const tmpDir = join(import.meta.dir, ".tmp-plugin-improvements");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "asset.txt"), "hello-url-asset");
  await Bun.write(join(tmpDir, "entrypoints", "bg.worker.ts"), `self.postMessage("pong");\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import assetUrl from "./asset.txt?url";\nimport MyWorker from "./bg.worker.ts?worker";\nexport default { matches: ["https://example.com/*"], main() { console.log(assetUrl, MyWorker); } };\n`,
  );

  const calls: string[] = [];
  const compat = fromVitePlugin([
    {
      name: "post-plugin",
      enforce: "post",
      transform(code) {
        calls.push("post");
        return code;
      },
    },
    {
      name: "pre-plugin",
      enforce: "pre",
      configResolved() {
        calls.push("configResolved");
      },
      transform(code) {
        calls.push("pre");
        return code;
      },
    },
  ]);

  try {
    const ctx = await createExtensionTestContext(tmpDir, { plugins: [compat] } as any);
    const contentJs = await ctx.readOutput("content-scripts/content.js");
    expect(contentJs).toContain(".runtime.getURL(");
    expect(contentJs).toContain("workers/bg.worker-");
    const workerFile = ctx.build.outputs.find((p) => p.replaceAll("\\", "/").includes("/workers/"));
    expect(workerFile).toBeDefined();
    expect(await Bun.file(workerFile!).text()).toContain("pong");
    expect(calls[0]).toBe("configResolved");
    expect(calls.indexOf("pre")).toBeLessThan(calls.indexOf("post"));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("fromUnplugin adapts UnpluginFactory, loadInclude/transformInclude fast-path, and build lifecycle hooks", async () => {
  const { fromUnplugin } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-unplugin");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "untouched.ts"),
    `export const plainValue = "__UNPLUGIN_SKIPPED__";\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import { virtualMsg } from "virtual:unplugin-msg";
import { plainValue } from "./untouched";
const marker = "__UNPLUGIN_TOKEN__";
console.log(virtualMsg, plainValue, marker);
`,
  );

  const lifecycle: string[] = [];
  const transformedIds: string[] = [];
  let seenFramework = "";

  const plugin = fromUnplugin(
    (opts: { greeting: string }, meta) => {
      seenFramework = meta.framework;
      return {
        name: "test-unplugin",
        buildStart() {
          lifecycle.push("buildStart");
        },
        buildEnd() {
          lifecycle.push("buildEnd");
        },
        writeBundle() {
          lifecycle.push("writeBundle");
        },
        resolveId(id) {
          if (id === "virtual:unplugin-msg") return id;
          return undefined;
        },
        loadInclude(id) {
          return id === "virtual:unplugin-msg";
        },
        load(id) {
          if (id === "virtual:unplugin-msg") {
            return `export const virtualMsg = ${JSON.stringify(opts.greeting)};`;
          }
          return undefined;
        },
        transformInclude(id) {
          return id.endsWith("background.ts");
        },
        transform(code, id) {
          transformedIds.push(id.replaceAll("\\", "/"));
          return code.replace("__UNPLUGIN_TOKEN__", "TRANSFORMED_OK");
        },
      };
    },
    { greeting: "hello-from-unplugin" },
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir, { plugins: [plugin] } as any);
    const bgJs = await ctx.readOutput("background.js");
    expect(seenFramework).toBe("bun");
    expect(bgJs).toContain("hello-from-unplugin");
    expect(bgJs).toContain("TRANSFORMED_OK");
    expect(bgJs).toContain("__UNPLUGIN_SKIPPED__");
    expect(transformedIds.some((id) => id.endsWith("background.ts"))).toBe(true);
    expect(transformedIds.some((id) => id.endsWith("untouched.ts"))).toBe(false);
    expect(lifecycle).toContain("buildStart");
    expect(lifecycle).toContain("buildEnd");
    expect(lifecycle).toContain("writeBundle");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("deduplicateSharedCssChunks extracts duplicated rules into chunks/shared-styles.css", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-css-dedupe-" + Date.now());
  const chunksDir = join(tmpDir, "chunks");
  await mkdir(chunksDir, { recursive: true });
  const sharedRule1 = `.btn-primary{display:inline-flex;align-items:center;padding:8px 16px;border-radius:6px;background:#4f46e5;color:#fff;font-weight:600}`;
  const sharedRule2 = `.card-panel{display:flex;flex-direction:column;gap:12px;padding:16px 20px;border:1px solid #e5e7eb;border-radius:10px;background:#ffffff}`;
  const sharedRule3 = `.badge-pill{display:inline-block;padding:2px 8px;border-radius:9999px;font-size:12px;line-height:16px;background:#eef2ff;color:#3730a3}`;
  const chunkA = join(chunksDir, "a.css");
  const chunkB = join(chunksDir, "b.css");
  await Bun.write(chunkA, `${sharedRule1}\n${sharedRule2}\n${sharedRule3}\n.only-a{color:red}\n`);
  await Bun.write(chunkB, `${sharedRule1}\n${sharedRule2}\n${sharedRule3}\n.only-b{color:blue}\n`);
  try {
    const sharedPath = await deduplicateSharedCssChunks([chunkA, chunkB], tmpDir);
    expect(sharedPath).toBeDefined();
    const sharedText = await Bun.file(sharedPath!).text();
    expect(sharedText).toContain(".btn-primary");
    expect(sharedText).toContain(".card-panel");
    expect(await Bun.file(chunkA).text()).not.toContain(".btn-primary");
    expect(await Bun.file(chunkB).text()).not.toContain(".btn-primary");
    expect(await Bun.file(chunkA).text()).toContain(".only-a");
    expect(await Bun.file(chunkB).text()).toContain(".only-b");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("jsx-in-.js and tsconfig wildcard * path mapping build cleanly", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-jsx-in-js-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "common"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react"), { recursive: true });
  await Bun.write(join(tmpDir, "node_modules", "react", "package.json"), `{"name":"react","version":"19.0.0"}\n`);
  await Bun.write(join(tmpDir, "node_modules", "react", "jsx-runtime.js"), `export const jsx = (t, p) => ({ t, p }); export const jsxs = jsx; export const Fragment = "fragment";\n`);
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "jsx-js-ext", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { baseUrl: "./", paths: { "@/*": ["*"] } } }),
  );
  await Bun.write(join(tmpDir, "common", "greeting.js"), `export const msg = "hi";\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "App.js"),
    `import { msg } from "@/common/greeting";\nexport function App() { return <div className="x">{msg}</div>; }\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "main.js"),
    `import { App } from "./App";\nconsole.log(App);\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>`,
  );
  try {
    const cfg = await loadConfig(tmpDir);
    expect(cfg.alias["@"]).toBe(tmpDir);
    const built = await buildExtension(tmpDir);
    expect(built.outputs.length).toBeGreaterThan(0);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("universal plugin adapters: fromRollupPlugin, fromRolldownPlugin, and fromEsbuildPlugin work in buildExtension", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-universal-plugins-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import rVal from "virtual:rollup-id";\nimport rdVal from "virtual:rolldown-id";\nimport esVal from "virtual:esbuild-id";\nconsole.log(rVal, rdVal, esVal);\n`,
  );
  try {
    const built = await buildExtension(tmpDir, {
      plugins: [
        fromRollupPlugin({
          name: "test-rollup",
          resolveId(id) {
            if (id === "virtual:rollup-id") return "\0rollup-id";
            return null;
          },
          load(id) {
            if (id === "\0rollup-id") return `export default "from-rollup";`;
            return null;
          },
        }),
        fromRolldownPlugin({
          name: "test-rolldown",
          resolveId(id) {
            if (id === "virtual:rolldown-id") return "\0rolldown-id";
            return null;
          },
          load(id) {
            if (id === "\0rolldown-id") return `export default "from-rolldown";`;
            return null;
          },
        }),
        fromEsbuildPlugin({
          name: "test-esbuild",
          setup(build) {
            build.onResolve({ filter: /^virtual:esbuild-id$/ }, () => ({
              path: "esbuild-id",
              namespace: "esbuild-ns",
            }));
            build.onLoad({ filter: /.*/, namespace: "esbuild-ns" }, () => ({
              contents: `export default "from-esbuild";`,
              loader: "js",
            }));
          },
        }),
      ],
    });
    const bgPath = built.outputs.find((p) => p.endsWith("background.js"));
    expect(bgPath).toBeDefined();
    const bgCode = await Bun.file(bgPath!).text();
    expect(bgCode).toContain("from-rollup");
    expect(bgCode).toContain("from-rolldown");
    expect(bgCode).toContain("from-esbuild");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("optional packages are found next to the file being compiled, not only in the working directory", async () => {
  const { solidPlugin } = await import("../src/frameworks");
  const { mkdir, rm, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const project = join(import.meta.dir, ".tmp-optional-from-file");
  await rm(project, { recursive: true, force: true });
  const stub = async (name: string, code: string) => {
    const dir = join(project, "node_modules", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "index.js" }));
    await writeFile(join(dir, "index.js"), code);
  };
  await stub("@babel/core", 'exports.transformAsync = async () => ({ code: "export default \\"compiled-by-stub\\";" });');
  await stub("babel-preset-solid", "module.exports = {};");
  await writeFile(join(project, "entry.jsx"), "export default 1;\n");
  try {
    // No rootDir given: the plugin defaults to the working directory (this repo), which has no Babel installed.
    const result = await Bun.build({ entrypoints: [join(project, "entry.jsx")], plugins: [solidPlugin()], target: "browser" });
    expect(result.success).toBe(true);
    expect(await result.outputs[0]!.text()).toContain("compiled-by-stub");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

/** Tailwind gets globs with forward slashes on every platform. */
const slash = (p: string) => p.replaceAll("\\", "/");

describe("Tailwind v3", () => {
  const project = join(import.meta.dir, ".tmp-tailwind-v3");
  const put = async (file: string, text: string) => {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await writeFile(join(project, file), text);
  };
  // Each test uses its own page folder: the stubbed config loader goes through require(), which caches by path.
  // Stand-ins for postcss and tailwindcss@3 that report what they were given, so the plugin's decisions can be asserted.
  const stubTailwind = async (version: string) => {
    await put("node_modules/postcss/package.json", JSON.stringify({ name: "postcss", version: "8.5.0", main: "index.js" }));
    await put(
      "node_modules/postcss/index.js",
      `module.exports = (plugins) => ({ process: async (css, o) => ({ css: css.replace(/@tailwind\\s+\\w+;/g, "") + "\\n.report { --report: REPORT" + Buffer.from(JSON.stringify(plugins.map((p) => p.__stub))).toString("base64").replace(/=+$/, "") + "; }" }) });`,
    );
    await put("node_modules/tailwindcss/package.json", JSON.stringify({ name: "tailwindcss", version, main: "index.js" }));
    await put("node_modules/tailwindcss/index.js", "module.exports = (config) => ({ __stub: { config } });");
    await put("node_modules/tailwindcss/loadConfig.js", "module.exports = (file) => require(file);");
  };
  const compile = async (entry: string) => {
    const result = await Bun.build({ entrypoints: [join(project, entry)], plugins: [tailwindPlugin(project)] });
    expect(result.success).toBe(true);
    return result.outputs[0]!.text();
  };
  const report = (css: string) => JSON.parse(Buffer.from(/REPORT([A-Za-z0-9+/]+)/.exec(css)![1]!, "base64").toString()) as Array<{ config?: { content?: unknown } }>;

  beforeEach(async () => {
    await rm(project, { recursive: true, force: true });
    await put("package.json", "{}");
  });
  afterEach(() => rm(project, { recursive: true, force: true }));

  test("compiles @tailwind directives with the nearest tailwind.config, anchoring content globs to the config's folder", async () => {
    await stubTailwind("3.4.17");
    await put("pages/a/tailwind.config.js", "module.exports = { content: ['index.html', 'src/**/*.tsx', '!src/skip.tsx'] };");
    await put("pages/a/src/index.css", "@tailwind base;\nbody { margin: 0; }\n");
    const css = await compile("pages/a/src/index.css");
    expect(css).not.toContain("@tailwind");
    expect(css).toContain("margin: 0");
    expect(report(css)[0]!.config!.content).toEqual([
      slash(join(project, "pages/a/index.html")),
      slash(join(project, "pages/a/src/**/*.tsx")),
      `!${slash(join(project, "pages/a/src/skip.tsx"))}`,
    ]);
  });

  test("a stylesheet that imports a shared Tailwind stylesheet is compiled as one unit, against its own page's config", async () => {
    await stubTailwind("3.4.17");
    await put("node_modules/@scope/ui/package.json", JSON.stringify({ name: "@scope/ui", version: "1.0.0" }));
    await put("node_modules/@scope/ui/global.css", "@tailwind base;\n@tailwind utilities;\n");
    await put("node_modules/@scope/ui/tailwind.config.js", "module.exports = { content: ['lib/**/*.tsx'] };");
    await put("pages/b/tailwind.config.js", "module.exports = { content: ['src/**/*.tsx'] };");
    await put("pages/b/src/index.css", "@import '@scope/ui/global.css';\nbody { margin: 0; }\n");
    const css = await compile("pages/b/src/index.css");
    expect(css).not.toContain("@import");
    expect(css).toContain("margin: 0");
    // Compiled once, with the page's content globs; not once for the shared file with the shared package's config.
    expect(report(css)).toHaveLength(1);
    expect(report(css)[0]!.config!.content).toEqual([slash(join(project, "pages/b/src/**/*.tsx"))]);
  });

  test("imports that hold no Tailwind directives are left for the bundler", async () => {
    await stubTailwind("3.4.17");
    await put("pages/a/base.css", "h1 { color: red; }\n");
    await put("pages/a/index.css", "@import './base.css';\nbody { margin: 0; }\n");
    const css = await compile("pages/a/index.css");
    expect(css).toContain("color: red");
    expect(css).not.toContain("REPORT");
  });

  test("Tailwind v4 projects are not routed through the v3 path", async () => {
    await stubTailwind("4.1.0");
    await put("pages/a/index.css", "@tailwind base;\n");
    expect(await compileTailwindStylesheet("@tailwind base;\n", join(project, "pages/a/index.css"), project)).toBeNull();
  });

  test("`?inline` stylesheets are compiled too (Vite runs them through Tailwind; Bun would inline the raw text)", async () => {
    await stubTailwind("3.4.17");
    await put("pages/c/tailwind.config.js", "module.exports = { content: ['src/**/*.tsx'] };");
    await put("pages/c/src/inline.css", "@tailwind base;\n.x { color: blue; }\n");
    await put("pages/c/src/entry.ts", "import css from './inline.css?inline';\nexport default css;\n");
    const result = await Bun.build({
      entrypoints: [join(project, "pages/c/src/entry.ts")],
      plugins: [createQueryImportsPlugin(undefined, project, undefined, undefined, (css, file) => compileTailwindStylesheet(css, file, project))],
    });
    expect(result.success).toBe(true);
    const out = await result.outputs[0]!.text();
    expect(out).toContain("REPORT");
    expect(out).not.toContain("@tailwind");
  });

  test("a real build compiles `?inline` Tailwind CSS in an entrypoint, with no plugin configured", async () => {
    await stubTailwind("3.4.17");
    await put("package.json", JSON.stringify({ name: "tw3-build", version: "1.0.0" }));
    await put("tailwind.config.js", "module.exports = { content: ['entrypoints/**/*.ts'] };");
    await put("entrypoints/styles.css", "@tailwind utilities;\n");
    await put("entrypoints/background.ts", "import css from './styles.css?inline';\nconsole.log(css);\n");
    const built = await buildExtension(project, { browser: "chrome" });
    const background = await Bun.file(join(built.outDir, "background.js")).text();
    expect(background).toContain("REPORT");
    expect(background).not.toContain("@tailwind");
  });

  test("a project with Tailwind v3 and postcss installed gets the Tailwind plugin automatically", async () => {
    await stubTailwind("3.4.17");
    expect(loadAutoFrameworkPlugins(project).map((p) => p.name)).toContain("extkit-tailwind");
    await rm(join(project, "node_modules/tailwindcss"), { recursive: true });
    await stubTailwind("4.1.0");
    expect(loadAutoFrameworkPlugins(project).map((p) => p.name)).not.toContain("extkit-tailwind");
  });
});
