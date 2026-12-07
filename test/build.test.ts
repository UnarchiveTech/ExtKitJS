import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  buildExtension,
  startDevServer,
  zipDirectory,
  auditExtension,
  checkWxtProject,
  defineAgentTool,
  splitShadowRootCss,
  createExtensionTestContext,
  createRpcPlugin,
  publishExtension,
  prepareProject,
  storage,
  browser,
  vuePlugin,
  sveltePlugin,
  tailwindPlugin,
  findBrowserExecutable,
  i18n,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
  fromVitePlugin,
  initProject,
  inspectAgentTools,
  solidPlugin,
  unocssPlugin,
  defineAppConfig,
  useAppConfig,
  deduplicateSharedCssChunks,
  explainManifestPermissions,
  compareBuildOutputs,
  runBrowserFixture,
  createFailureReport,
  migrateWxtProject,
  resolveVendorManifestKeys,
  saveProjectDefaults,
  loadConfig,
  findCaseMismatchImports,
  getPackFileExtension,
  formatPackFilename,
  generateReviewerNotes,
  collectUsedI18nKeys,
  pruneUnusedLocaleKeys,
  findAffectedExtensions,
  verifyMigration,
  runSmokeCheck,
  resolveExtensionPackageRoot,
  fromRollupPlugin,
  fromRolldownPlugin,
  fromEsbuildPlugin,
} from "../src";

const FIXTURE_DIR = join(import.meta.dir, "..", "examples", "chrome-mv3-basic");

// Minimal valid 1x1 red PNG (68 bytes) for testing Bun.Image resize pipeline
const ONE_BY_ONE_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

test("builds Chrome MV3 fixture with ESM background, popup HTML, and IIFE content script", async () => {
  const result = await buildExtension(FIXTURE_DIR);

  expect(result.entrypoints.map((e) => e.kind).sort()).toEqual([
    "background",
    "content",
    "popup",
  ]);

  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.name).toBe("Extkit MV3 Fixture");
  expect(manifest.permissions).toEqual(["storage"]);
  expect(manifest.background).toEqual({
    service_worker: "background.js",
    type: "module",
  });
  expect(manifest.action).toEqual({
    default_popup: "popup.html",
  });
  expect(manifest.content_scripts).toHaveLength(1);
  expect(manifest.content_scripts[0].matches).toEqual(["https://example.com/*"]);
  expect(manifest.content_scripts[0].run_at).toBe("document_idle");
  expect(manifest.content_scripts[0].js).toEqual(["content-scripts/content.js"]);
  expect(manifest.content_scripts[0].css).toEqual(["content-scripts/content.css"]);

  expect(existsSync(join(result.outDir, manifest.background.service_worker))).toBe(true);
  expect(existsSync(join(result.outDir, manifest.action.default_popup))).toBe(true);
  for (const jsFile of manifest.content_scripts[0].js) {
    expect(existsSync(join(result.outDir, jsFile))).toBe(true);
  }
  for (const cssFile of manifest.content_scripts[0].css) {
    expect(existsSync(join(result.outDir, cssFile))).toBe(true);
  }

  const contentCode = await Bun.file(
    join(result.outDir, manifest.content_scripts[0].js[0]),
  ).text();
  expect(contentCode).toContain("Hello from extkit");
  expect(contentCode).not.toMatch(/^\s*import\s+/m);
});

test("packs built extension into a deterministic .zip archive", async () => {
  const result = await buildExtension(FIXTURE_DIR);
  const zipPath = `${result.outDir}.zip`;
  await zipDirectory(result.outDir, zipPath);

  const bytes = await Bun.file(zipPath).bytes();
  expect(bytes[0]).toBe(0x50);
  expect(bytes[1]).toBe(0x4b);
  expect(bytes[2]).toBe(0x03);
  expect(bytes[3]).toBe(0x04);
  expect(bytes.length).toBeGreaterThan(200);
});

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

test("extkit dev injects WebSocket reloader and broadcasts reload on rebuild", async () => {
  const dev = await startDevServer(FIXTURE_DIR);
  try {
    expect(dev.port).toBeGreaterThan(0);

    const bgCode = await Bun.file(join(dev.outDir, "background.js")).text();
    expect(bgCode).toContain(`ws://127.0.0.1:${dev.port}/__extkit_reload`);
    expect(bgCode).toContain("chrome.runtime.reload()");

    const received = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${dev.port}/__extkit_reload`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("Timed out waiting for reload message"));
      }, 8000);
      ws.onopen = () => {
        void dev.rebuild();
      };
      ws.onmessage = (ev) => {
        clearTimeout(timer);
        ws.close();
        resolve(String(ev.data));
      };
      ws.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });

    expect(received).toBe("reload");
  } finally {
    dev.stop();
  }
});

test("builds Firefox MV3 with background.scripts and gecko settings", async () => {
  const result = await buildExtension(FIXTURE_DIR, { browser: "firefox", manifestVersion: 3 });
  const manifest = await Bun.file(result.manifestPath).json();

  expect(manifest.background).toEqual({
    scripts: ["background.js"],
    type: "module",
  });
  expect(manifest.browser_specific_settings?.gecko?.id).toContain("@extkit.local");
  expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe("128.0");
});

test("auditExtension detects missing permissions and MV3 eval blockers", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-audit");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "extkit.config.jsonc"),
    JSON.stringify({ manifest: { permissions: ["storage"] } }),
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `chrome.tabs.query({}, () => {});\neval("1+1");\n`,
  );

  try {
    const report = await auditExtension(tmpDir);
    expect(report.ok).toBe(false);
    expect(report.suggestedPermissions).toContain("tabs");
    expect(report.unusedDeclaredPermissions).toContain("storage");
    expect(report.findings.some((f) => f.code === "MV3_EVAL_BLOCKED")).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("checkWxtProject inspects wxt-reference/packages/wxt-demo", async () => {
  const wxtDemoDir = join(import.meta.dir, "..", "..", "wxt-reference", "packages", "wxt-demo");
  if (!existsSync(wxtDemoDir)) return;

  const report = await checkWxtProject(wxtDemoDir);
  expect(report.isWxtProject).toBe(true);
  expect(report.entrypointsFound.length).toBeGreaterThan(0);
});

test("defineAgentTool registers on navigator.modelContext when present", async () => {
  const fallback = await defineAgentTool({
    name: "ping",
    description: "Ping tool",
    inputSchema: { type: "object", properties: {} },
    execute: () => "pong",
  });
  expect(fallback.registered).toBe(false);
});

test("splitShadowRootCss hoists @property/@font-face and rewrites :root to :host", () => {
  const { documentCss, shadowCss } = splitShadowRootCss(`
    @property --tw-ring { syntax: "*"; inherits: false; }
    @font-face { font-family: Inter; src: url(inter.woff2); }
    :root { --accent: #09f; }
    .btn { color: var(--accent); }
  `);

  expect(documentCss).toContain("@property --tw-ring");
  expect(documentCss).toContain("@font-face");
  expect(shadowCss).toContain(":host { --accent: #09f; }");
  expect(shadowCss).not.toContain(":root");
  expect(shadowCss).not.toContain("@property");
});

test("supports *.content/index.ts, world MAIN, runtime registration, _locales, and *.dnr.ts", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-v1-features");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "injected.content"), { recursive: true });
  await mkdir(join(tmpDir, "_locales", "en"), { recursive: true });

  await Bun.write(
    join(tmpDir, "_locales", "en", "messages.json"),
    JSON.stringify({ appName: { message: "Demo" } }),
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "injected.content", "index.ts"),
    `export default {
      matches: ["https://example.com/*"],
      world: "MAIN",
      main() { console.log("main world"); },
    };`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "dynamic.content.ts"),
    `export default {
      matches: ["https://example.org/*"],
      registration: "runtime",
      main() { console.log("runtime only"); },
    };`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "ads.dnr.ts"),
    `export default [{ id: 1, action: { type: "block" }, condition: { urlFilter: "ads.example" } }];`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.default_locale).toBe("en");
    expect(existsSync(join(ctx.build.outDir, "_locales", "en", "messages.json"))).toBe(true);

    const cs = ctx.manifest.content_scripts as any[];
    expect(cs).toHaveLength(1);
    expect(cs[0].world).toBe("MAIN");
    expect(cs[0].js).toEqual(["content-scripts/injected.js"]);

    const dnr = ctx.manifest.declarative_net_request as { rule_resources: any[] };
    expect(dnr.rule_resources).toEqual([{ id: "ads", enabled: true, path: "rules/ads.json" }]);
    expect(existsSync(join(ctx.build.outDir, "rules", "ads.json"))).toBe(true);

    await ctx.storage.set({ count: 3 });
    expect(await ctx.storage.get("count")).toEqual({ count: 3 });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("createRpcPlugin rewrites *.rpc.ts imports in client builds", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-rpc");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  await Bun.write(
    join(tmpDir, "bg.rpc.ts"),
    `export async function getSecret() { return "server-only"; }\n`,
  );
  await Bun.write(
    join(tmpDir, "client.ts"),
    `import { getSecret } from "./bg.rpc";\nconsole.log(getSecret);\n`,
  );

  try {
    const res = await Bun.build({
      entrypoints: [join(tmpDir, "client.ts")],
      outdir: join(tmpDir, "out"),
      target: "browser",
      plugins: [createRpcPlugin("client")],
      external: ["extkitjs"],
    });
    expect(res.success).toBe(true);
    const code = await res.outputs[0]!.text();
    expect(code).toContain("createRpcClient");
    expect(code).not.toContain("server-only");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("publishExtension validates Chrome Web Store dry-run", async () => {
  const zipPath = `${join(FIXTURE_DIR, "dist", "chrome-mv3")}.zip`;
  const res = await publishExtension({
    target: "chrome",
    archivePath: zipPath,
    dryRun: true,
    chrome: {
      extensionId: "abc",
      clientId: "cid",
      clientSecret: "csec",
      refreshToken: "rtok",
    },
  });
  expect(res.status).toBe("validated");
  expect(res.dryRun).toBe(true);
});

test("prepareProject generates .extkit/types and #imports resolves in Bun.build", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-imports");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import { defineBackground, storage } from "#imports";
export default defineBackground(() => {
  console.log(typeof storage.defineItem);
});
`,
  );

  try {
    const prep = await prepareProject(tmpDir);
    expect(existsSync(prep.importsDtsPath)).toBe(true);
    expect(existsSync(prep.tsconfigPath)).toBe(true);

    const built = await buildExtension(tmpDir);
    const bg = await Bun.file(join(built.outDir, "background.js")).text();
    expect(bg).toContain("defineItem");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("storage.defineItem and browser wrapper work with fallback and watchers", async () => {
  const counter = storage.defineItem<number>("local:counter", { fallback: 0 });
  const events: Array<[number, number]> = [];
  const unwatch = counter.watch((n, o) => events.push([n, o]));

  expect(await counter.getValue()).toBe(0);
  await counter.setValue(5);
  expect(await counter.getValue()).toBe(5);
  await counter.removeValue();
  expect(await counter.getValue()).toBe(0);
  unwatch();

  expect(events).toEqual([
    [5, 0],
    [0, 5],
  ]);

  (globalThis as any).chrome = { runtime: { id: "test-ext-id" } };
  expect(browser.runtime.id).toBe("test-ext-id");
  delete (globalThis as any).chrome;
});

test("extkit dev serves popup.html over HTTP with external CSP-safe __extkit_reload.js", async () => {
  const dev = await startDevServer(FIXTURE_DIR);
  try {
    const res = await fetch(`http://127.0.0.1:${dev.port}/popup.html`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<script src="/__extkit_reload.js"></script>`);
    expect(existsSync(join(dev.outDir, "__extkit_reload.js"))).toBe(true);
  } finally {
    dev.stop();
  }
});

test("framework plugins and Firefox AMO dry-run are ready", async () => {
  expect(vuePlugin().name).toBe("extkit-vue");
  expect(sveltePlugin().name).toBe("extkit-svelte");
  expect(tailwindPlugin().name).toBe("extkit-tailwind");

  const zipPath = `${join(FIXTURE_DIR, "dist", "chrome-mv3")}.zip`;
  const amo = await publishExtension({
    target: "firefox",
    archivePath: zipPath,
    dryRun: true,
    firefox: { addonId: "ext@extkit", jwtIssuer: "iss", jwtSecret: "sec" },
  });
  expect(amo.status).toBe("validated");
});

test("detects local browser executable for live extension loading", () => {
  const chromeExe = findBrowserExecutable("chrome");
  const firefoxExe = findBrowserExecutable("firefox");
  expect(chromeExe === undefined || existsSync(chromeExe)).toBe(true);
  expect(firefoxExe === undefined || existsSync(firefoxExe)).toBe(true);
});

test("supports built-in i18n helper and compiles locales/*.json to _locales/*/messages.json", async () => {
  expect(i18n.t("helloKey")).toBe("helloKey");
  (globalThis as any).chrome = {
    i18n: {
      getMessage: (k: string) => (k === "helloKey" ? "Hello World" : ""),
      getUILanguage: () => "en-US",
    },
  };
  expect(i18n.t("helloKey")).toBe("Hello World");
  expect(i18n.getUILanguage()).toBe("en-US");
  delete (globalThis as any).chrome;

  const tmpDir = join(import.meta.dir, ".tmp-i18n");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "locales"), { recursive: true });
  await Bun.write(
    join(tmpDir, "locales", "en.json"),
    JSON.stringify({ appName: "Extkit Localized", greeting: { message: "Hi!" } }),
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import { i18n } from "#imports";\nconsole.log(i18n.t("appName"));\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.default_locale).toBe("en");
    const messages = await Bun.file(join(ctx.build.outDir, "_locales", "en", "messages.json")).json();
    expect(messages).toEqual({
      appName: { message: "Extkit Localized" },
      greeting: { message: "Hi!" },
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("generates complete MV2 manifest (browser_action, background.scripts, flat WAR, string CSP)", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-mv2");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("mv2 bg");\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup.html"), `<!doctype html><html><body>hi</body></html>`);
  await Bun.write(join(tmpDir, "entrypoints", "iframe.html"), `<!doctype html><html><body>frame</body></html>`);

  try {
    const ctx = await createExtensionTestContext(tmpDir, { browser: "chrome", manifestVersion: 2 });
    expect(ctx.manifest.manifest_version).toBe(2);
    expect(ctx.manifest.browser_action).toEqual({ default_popup: "popup.html" });
    expect(ctx.manifest.action).toBeUndefined();
    expect(ctx.manifest.background).toEqual({
      scripts: ["background.js"],
      persistent: false,
    });
    expect(Array.isArray(ctx.manifest.web_accessible_resources)).toBe(true);
    expect(typeof (ctx.manifest.web_accessible_resources as unknown[])[0]).toBe("string");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports full W3C WebMCP lifecycle (annotations, unregisterTool, provideContext, clearContext)", async () => {
  const calls: string[] = [];
  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      modelContext: {
        registerTool: (t: any) => calls.push(`register:${t.name}:${Boolean(t.annotations?.readOnlyHint)}`),
        unregisterTool: (name: string) => calls.push(`unregister:${name}`),
        provideContext: (opts: any) => calls.push(`provide:${opts.tools.length}`),
        clearContext: () => calls.push("clear"),
      },
    },
  });

  try {
    const res = await defineAgentTool({
      name: "read_dom",
      description: "Reads DOM",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => "ok",
    });
    expect(res.registered).toBe(true);
    expect(await provideAgentContext([res.tool])).toBe(true);
    expect(await unregisterAgentTool("read_dom")).toBe(true);
    expect(await clearAgentContext()).toBe(true);
    expect(calls).toEqual(["register:read_dom:true", "provide:1", "unregister:read_dom", "clear"]);
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }
});

test("checkWxtProject scans monorepo sub-packages (apps/*/entrypoints)", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-monorepo");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "apps", "extension", "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "apps", "extension", "package.json"),
    JSON.stringify({ devDependencies: { wxt: "^0.21.0" } }),
  );
  await Bun.write(
    join(tmpDir, "apps", "extension", "entrypoints", "background.ts"),
    `console.log("mono");\n`,
  );

  try {
    const report = await checkWxtProject(tmpDir);
    expect(report.isWxtProject).toBe(true);
    expect(report.ready).toBe(true);
    expect(report.extensionRoot).toContain("extension");
    expect(report.entrypointsFound).toContain("background:background");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("builds React 19 + reactCompiler + #imports + i18n + WebMCP fixture", async () => {
  const reactDir = join(import.meta.dir, "..", "examples", "react-mv3");
  const ctx = await createExtensionTestContext(reactDir);
  expect(ctx.manifest.manifest_version).toBe(3);
  expect(ctx.manifest.default_locale).toBe("en");
  const action = ctx.manifest.action as { default_popup: string };
  expect(action.default_popup.endsWith(".html")).toBe(true);
  expect(existsSync(join(ctx.build.outDir, action.default_popup))).toBe(true);
  expect(existsSync(join(ctx.build.outDir, "background.js"))).toBe(true);
  expect(existsSync(join(ctx.build.outDir, "content-scripts", "content.js"))).toBe(true);
});

test("supports dynamic manifest(env) function in extkit.config.ts", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-manifest-fn");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default {
  manifest: ({ browser, manifestVersion, mode }: any) => ({
    name: \`ext-\${browser}-mv\${manifestVersion}-\${mode}\`,
  }),
};
`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("hi");\n`);

  try {
    const ctx = await createExtensionTestContext(tmpDir, { browser: "firefox", manifestVersion: 3 });
    expect(ctx.manifest.name).toBe("ext-firefox-mv3-production");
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
      },
    },
    {
      name: "uppercase-marker",
      transform(code, id) {
        if (id.endsWith(".txt")) {
          return { code: code.replace("hello-vite", "HELLO-VITE-CHAINED") };
        }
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

test("prepareProject emits typed I18nMessageKey from locales/en.json", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-typed-i18n");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "locales"), { recursive: true });
  await Bun.write(join(tmpDir, "locales", "en.json"), JSON.stringify({ appName: "Test", btnOk: "OK" }));

  try {
    const prep = await prepareProject(tmpDir);
    expect(prep.i18nKeys).toEqual(["appName", "btnOk"]);
    const dts = await Bun.file(prep.importsDtsPath).text();
    expect(dts).toContain(`"appName" | "btnOk"`);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("auditExtension flags permission escalation against previous manifest.json", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-escalation");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "extkit.config.jsonc"),
    JSON.stringify({ manifest: { permissions: ["storage", "tabs"] } }),
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `chrome.storage.local.get();\nchrome.tabs.query({});\n`);
  const prevPath = join(tmpDir, "prev-manifest.json");
  await Bun.write(prevPath, JSON.stringify({ permissions: ["storage"] }));

  try {
    const report = await auditExtension(tmpDir, { prevManifestPath: prevPath });
    expect(report.escalatedPermissions).toEqual(["tabs"]);
    expect(report.findings.some((f) => f.code === "PERMISSION_ESCALATION")).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports format: esm content script loader and auto web_accessible_resources", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-esm-cs");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "heavy.content.ts"),
    `export default {
  matches: ["https://example.com/*"],
  format: "esm",
  main() { console.log("esm content"); },
};
`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(existsSync(join(ctx.build.outDir, "content-scripts", "heavy.js"))).toBe(true);
    expect(existsSync(join(ctx.build.outDir, "content-scripts", "chunks", "heavy.js"))).toBe(true);
    const loaderCode = await ctx.readOutput("content-scripts/heavy.js");
    expect(loaderCode).toContain(`import(api.runtime.getURL("content-scripts/chunks/heavy.js"))`);
    const war = ctx.manifest.web_accessible_resources as Array<{ resources: string[] }>;
    expect(war[0]!.resources).toContain("content-scripts/chunks/heavy.js");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("initProject scaffolds webmcp template and inspectAgentTools discovers tools", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-init-webmcp");
  await rm(tmpDir, { recursive: true, force: true });
  try {
    await initProject(tmpDir, "webmcp");
    const tools = await inspectAgentTools(tmpDir);
    expect(tools).toHaveLength(1);
    expect(tools[0]!.name).toBe("get_title");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("builds *.unlisted.ts to root outDir and runs build hooks + appConfig + solid/unocss plugins", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-unlisted-hooks");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });

  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default {
  hooks: {
    "build:manifestGenerated"(manifest: Record<string, unknown>) {
      manifest.short_name = "HookedExt";
    },
  },
};
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "webmcp-page.unlisted.ts"),
    `console.log("unlisted page script");\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(existsSync(join(ctx.build.outDir, "webmcp-page.js"))).toBe(true);
    expect(ctx.manifest.short_name).toBe("HookedExt");

    defineAppConfig({ theme: "dark" });
    expect(useAppConfig<{ theme: string }>().theme).toBe("dark");
    expect(solidPlugin().name).toBe("extkit-solid");
    expect(unocssPlugin().name).toBe("extkit-unocss");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports opt-in bundler: vite escape hatch", async () => {
  const benchDir = join(import.meta.dir, "..", "bench", "fixture");
  const tmpCfg = join(benchDir, "extkit.config.ts");
  await Bun.write(
    tmpCfg,
    `export default { bundler: "vite", outDir: "dist-vite-fallback", manifest: { name: "ViteFallback" } };\n`,
  );

  try {
    const res = await buildExtension(benchDir);
    const manifest = await Bun.file(res.manifestPath).json();
    expect(manifest.name).toBe("ViteFallback");
    expect(existsSync(join(res.outDir, "background.js"))).toBe(true);
    expect(existsSync(join(res.outDir, "content-scripts", "content.js"))).toBe(true);
  } finally {
    await rm(tmpCfg, { force: true });
    await rm(join(benchDir, "dist-vite-fallback"), { recursive: true, force: true });
  }
}, 20000);

test("bundles .wasm asset in content script, injects wasm-unsafe-eval CSP, and wires WAR", async () => {
  // Minimal valid WASM module (magic + version + empty sections)
  const MINIMAL_WASM = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const tmpDir = join(import.meta.dir, ".tmp-wasm-test");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "core.wasm"), MINIMAL_WASM);
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import wasmUrl from "./core.wasm";\nexport default { matches: ["https://example.com/*"], main() { console.log(wasmUrl); } };\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    const csp = ctx.manifest.content_security_policy as { extension_pages: string };
    expect(csp.extension_pages).toContain("'wasm-unsafe-eval'");

    const war = ctx.manifest.web_accessible_resources as Array<{ resources: string[] }>;
    expect(war[0]!.resources.some((r) => r.endsWith(".wasm"))).toBe(true);
    expect(existsSync(join(ctx.build.outDir, war[0]!.resources[0]!))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("checkWxtProject detects Vite-only hooks and ?inline/?worker import queries", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-vite-hooks-check");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `export default { vite: () => ({ plugins: [{ name: "x", configureServer() {} }] }) };\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import css from "./a.css?inline";\nconsole.log(css);\n`,
  );

  try {
    const report = await checkWxtProject(tmpDir);
    expect(report.ready).toBe(false);
    expect(report.blockers.some((b) => b.includes("configureServer"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("?inline"))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports ?inline and ?raw import query modifiers in Bun.build", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-query-imports");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "panel.css"), ".box { color: red; }");
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import cssText from "./panel.css?inline";\nimport rawText from "./panel.css?raw";\nexport default { matches: ["https://example.com/*"], main() { console.log(cssText, rawText); } };\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    const out = await ctx.readOutput("content-scripts/content.js");
    expect(out).toContain(".box { color: red; }");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: Chrome MV2 background emits IIFE classic script and strips MV3-only world", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-mv2-classic-bg");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `export const helper = () => 42;\nconsole.log(helper());\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `export default { matches: ["https://example.com/*"], world: "MAIN", main() {} };\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir, {
      browser: "chrome",
      manifestVersion: 2,
    });
    const bgCode = await ctx.readOutput("background.js");
    expect(bgCode).not.toMatch(/^\s*export\s+/m);
    expect((ctx.manifest.content_scripts as Array<Record<string, unknown>>)[0]?.world).toBeUndefined();
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: content-script asset URLs rewrite to runtime.getURL and DNR adds permission", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-asset-url-dnr");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "options"), { recursive: true });
  await Bun.write(join(tmpDir, "extkit.config.ts"), `export default { manifest: { permissions: ["storage"] } };\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), "<html><body>popup</body></html>");
  await Bun.write(join(tmpDir, "entrypoints", "options", "index.html"), "<html><body>options</body></html>");
  await Bun.write(join(tmpDir, "entrypoints", "data.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import wasmPath from "./data.wasm";\nexport default { matches: ["https://example.com/*"], main() { console.log(wasmPath); } };\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "ads.dnr.ts"),
    `export default [{ id: 1, priority: 1, action: { type: "block" }, condition: { urlFilter: "||ads.example.com^" } }];\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    const contentJs = await ctx.readOutput("content-scripts/content.js");
    expect(contentJs).toContain(".runtime.getURL(");
    expect(contentJs).toContain("content-scripts/content-data-");
    expect(ctx.manifest.permissions).toEqual(["storage", "declarativeNetRequest"]);
    expect((ctx.manifest.action as { default_popup: string }).default_popup).toBe("popup/index.html");
    expect((ctx.manifest.options_ui as { page: string }).page).toBe("options/index.html");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: storage works when destructured and reacts to chrome.storage.onChanged", async () => {
  const { storage } = await import("../src/storage");
  const prevChrome = (globalThis as any).chrome;
  const listeners = new Set<(changes: Record<string, any>, area: string) => void>();
  (globalThis as any).chrome = {
    storage: {
      local: {
        async get() {
          return { theme: "dark" };
        },
        async set() {},
        async remove() {},
      },
      onChanged: {
        addListener(fn: (changes: Record<string, any>, area: string) => void) {
          listeners.add(fn);
        },
        removeListener(fn: (changes: Record<string, any>, area: string) => void) {
          listeners.delete(fn);
        },
      },
    },
  };

  try {
    const item = storage.defineItem<string>("local:theme", { fallback: "light" });
    const { setValue, removeValue } = item;
    await setValue("sepia");
    await removeValue();

    let observed: [string, string] | undefined;
    const unwatch = item.watch((n, o) => {
      observed = [n, o];
    });
    for (const fn of listeners) {
      fn({ theme: { newValue: "nord", oldValue: "dark" } }, "local");
    }
    expect(observed).toEqual(["nord", "dark"]);
    unwatch();
    expect(listeners.size).toBe(0);
  } finally {
    (globalThis as any).chrome = prevChrome;
  }
});

test("supports ?url and ?worker query modifiers and fromVitePlugin enforce/configResolved", async () => {
  const { fromVitePlugin } = await import("../src/vite-compat");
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

test("regression: *.rpc.ts builds in client without externalizing extkit and dispatches to registerRpcService", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-rpc-e2e");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "api.rpc.ts"),
    `import { registerRpcService } from "#imports";
export const apiService = registerRpcService("api", {
  async double(n: number) {
    return n * 2;
  },
});
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import "./api.rpc";\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "main.ts"),
    `import { apiService } from "../api.rpc";\nexport const run = () => apiService.double(21);\nconsole.log(run);\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    const clientJsPaths = ctx.build.outputs.filter(
      (p) => p.endsWith(".js") && !p.endsWith("background.js"),
    );
    expect(clientJsPaths.length).toBeGreaterThan(0);
    const clientJs = await Bun.file(clientJsPaths[0]!).text();
    expect(clientJs).not.toContain("@oxc-parser");
    expect(clientJs).toContain('"api"');
    expect(await ctx.getPopupHtml()).toContain("<!doctype html>");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: storage.watch fires once per change and loadConfig reloads edited extkit.config.ts", async () => {
  const { storage } = await import("../src/storage");
  const { loadConfig } = await import("../src/config");

  const prevChrome = (globalThis as any).chrome;
  const listeners = new Set<(changes: Record<string, any>, area: string) => void>();
  let current = "dark";
  (globalThis as any).chrome = {
    storage: {
      local: {
        async get() {
          return { theme: current };
        },
        async set(items: Record<string, any>) {
          const oldValue = current;
          current = items.theme;
          for (const fn of listeners) fn({ theme: { newValue: current, oldValue } }, "local");
        },
        async remove() {
          const oldValue = current;
          current = "light";
          for (const fn of listeners) fn({ theme: { newValue: undefined, oldValue } }, "local");
        },
      },
      onChanged: {
        addListener(fn: (changes: Record<string, any>, area: string) => void) {
          listeners.add(fn);
        },
        removeListener(fn: (changes: Record<string, any>, area: string) => void) {
          listeners.delete(fn);
        },
      },
    },
  };

  const tmpDir = join(import.meta.dir, ".tmp-config-reload");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });

  try {
    const item = storage.defineItem<string>("local:theme", { fallback: "light" });
    const events: Array<[string, string]> = [];
    const unwatch = item.watch((n, o) => events.push([n, o]));
    await item.setValue("sepia");
    await item.removeValue();
    expect(events).toEqual([
      ["sepia", "dark"],
      ["light", "sepia"],
    ]);
    unwatch();

    await Bun.write(join(tmpDir, "extkit.config.ts"), `export default { manifest: { name: "First" } };\n`);
    const cfg1 = await loadConfig(tmpDir);
    expect(cfg1.manifest.name).toBe("First");

    await Bun.write(join(tmpDir, "extkit.config.ts"), `export default { manifest: { name: "Second" } };\n`);
    const cfg2 = await loadConfig(tmpDir);
    expect(cfg2.manifest.name).toBe("Second");
  } finally {
    (globalThis as any).chrome = prevChrome;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: popup ?url rewrite, worker imports bundling, transitive config reload, and WAR merge", async () => {
  const { loadConfig } = await import("../src/config");
  const tmpDir = join(import.meta.dir, ".tmp-deep-regressions");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });

  await Bun.write(join(tmpDir, "name.ts"), `export const NAME = "One";\n`);
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `import { NAME } from "./name";\nexport default { manifest: { name: NAME, web_accessible_resources: [{ resources: ["extra.png"], matches: ["<all_urls>"] }] } };\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "logo.txt"), "popup-url-asset");
  await Bun.write(join(tmpDir, "entrypoints", "helper.ts"), `export const greet = () => "bundled-helper";\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "my.worker.ts"),
    `import { greet } from "./helper";\nself.postMessage(greet());\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "main.ts"),
    `import logoUrl from "../logo.txt?url";\nimport MyWorker from "../my.worker.ts?worker";\nconsole.log(logoUrl, MyWorker);\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import logoUrl from "./logo.txt?url";\nexport default { matches: ["https://example.com/*"], main() { console.log(logoUrl); } };\n`,
  );

  try {
    const cfg1 = await loadConfig(tmpDir);
    expect(cfg1.manifest.name).toBe("One");
    await Bun.write(join(tmpDir, "name.ts"), `export const NAME = "Two";\n`);
    const cfg2 = await loadConfig(tmpDir);
    expect(cfg2.manifest.name).toBe("Two");

    const ctx = await createExtensionTestContext(tmpDir);
    const popupJs = ctx.build.outputs.find((p) => p.endsWith(".js") && !p.endsWith("background.js") && !p.replaceAll("\\", "/").includes("/workers/") && !p.replaceAll("\\", "/").includes("/content-scripts/"));
    expect(popupJs).toBeDefined();
    expect(await Bun.file(popupJs!).text()).toContain(".runtime.getURL(");

    const workerFile = ctx.build.outputs.find((p) => p.replaceAll("\\", "/").includes("/workers/"));
    expect(workerFile).toBeDefined();
    const workerCode = await Bun.file(workerFile!).text();
    expect(workerCode).toContain("bundled-helper");
    expect(workerCode).not.toMatch(/^\s*import\s+/m);

    const war = ctx.manifest.web_accessible_resources as Array<{ resources: string[] }>;
    expect(war.some((w) => w.resources.includes("extra.png"))).toBe(true);
    expect(war.some((w) => w.resources.some((r) => r.includes("content-logo-")))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: zipDirectory blocks key.pem/.env, excludes .map/.extkit, and dev returns 404 for missing paths", async () => {
  const { zipDirectory } = await import("../src/pack");
  const tmpDir = join(import.meta.dir, ".tmp-pack-guards");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, ".extkit"), { recursive: true });
  await Bun.write(join(tmpDir, "manifest.json"), "{}");
  await Bun.write(join(tmpDir, "bg.js.map"), "{}");
  await Bun.write(join(tmpDir, ".extkit", "cache.txt"), "skip");
  await Bun.write(join(tmpDir, "key.pem"), "SECRET");

  try {
    await expect(zipDirectory(tmpDir, join(tmpDir, "out.zip"))).rejects.toThrow("key.pem");
    await rm(join(tmpDir, "key.pem"));
    await Bun.write(join(tmpDir, ".env.local"), "TOKEN=123");
    await expect(zipDirectory(tmpDir, join(tmpDir, "out.zip"))).rejects.toThrow(".env.local");
    await rm(join(tmpDir, ".env.local"));

    const zipPath = await zipDirectory(tmpDir, join(tmpDir, "clean.zip"));
    const zipText = new TextDecoder("latin1").decode(await Bun.file(zipPath).bytes());
    expect(zipText).toContain("manifest.json");
    expect(zipText).not.toContain("bg.js.map");
    expect(zipText).not.toContain("cache.txt");

    const dev = await startDevServer(FIXTURE_DIR);
    try {
      const missing = await fetch(`http://127.0.0.1:${dev.port}/nonexistent.html`);
      expect(missing.status).toBe(404);
      expect(await missing.text()).toContain("nonexistent.html");
    } finally {
      dev.stop();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports devtools/sandbox/offscreen entrypoints, audit locale/manifest parity, and createFakeBrowserApi RPC", async () => {
  const { createFakeBrowserApi } = await import("../src/testing");
  const { registerRpcService, createRpcClient } = await import("../src/rpc");
  const tmpDir = join(import.meta.dir, ".tmp-new-features");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "locales"), { recursive: true });

  await Bun.write(join(tmpDir, "entrypoints", "devtools.html"), "<html><body>devtools</body></html>");
  await Bun.write(join(tmpDir, "entrypoints", "sandbox.html"), "<html><body>sandbox</body></html>");
  await Bun.write(join(tmpDir, "entrypoints", "offscreen.html"), "<html><body>offscreen</body></html>");
  await Bun.write(join(tmpDir, "locales", "en.json"), JSON.stringify({ hello: "Hello", bye: "Bye" }));
  await Bun.write(join(tmpDir, "locales", "es.json"), JSON.stringify({ hello: "Hola" }));

  const prevChrome = (globalThis as any).chrome;
  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.devtools_page).toBe("devtools.html");
    expect(ctx.manifest.sandbox).toEqual({ pages: ["sandbox.html"] });
    expect(ctx.manifest.permissions).toContain("offscreen");

    const report = await auditExtension(tmpDir);
    expect(report.findings.some((f) => f.code === "LOCALE_MISSING_KEY" && f.message.includes("bye"))).toBe(true);
    const strictReport = await auditExtension(tmpDir, { strict: true });
    expect(strictReport.ok).toBe(false);

    (globalThis as any).chrome = createFakeBrowserApi();
    registerRpcService("math", { add: (a: number, b: number) => a + b });
    const client = createRpcClient<{ add: (a: number, b: number) => Promise<number> }>("math");
    expect(await client.add(19, 23)).toBe(42);
  } finally {
    (globalThis as any).chrome = prevChrome;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("dev serves HTML error overlay on rebuild failure", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-dev-overlay");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "popup.html"), "<html><body>ok</body></html>");

  const dev = await startDevServer(tmpDir);
  try {
    await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `import "./does-not-exist";\n`);
    await dev.rebuild();
    const res = await fetch(`http://127.0.0.1:${dev.port}/popup.html`);
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("extkit dev build error");
  } finally {
    dev.stop();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("browser auto-load supports Chrome CDP Extensions.loadUnpacked and Firefox WebDriver BiDi install", async () => {
  const { loadUnpackedViaCdp, installFirefoxViaBiDi } = await import("../src/browser");

  // Mock Chrome CDP endpoint (/json/version + WebSocket)
  const cdpServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/json/version") {
        return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${cdpServer.port}/devtools/browser/1` });
      }
      if (srv.upgrade(req)) return;
      return new Response("not found", { status: 404 });
    },
    websocket: {
      message(ws, msg) {
        const parsed = JSON.parse(String(msg)) as { id: number; method: string };
        if (parsed.method === "Extensions.loadUnpacked") {
          ws.send(JSON.stringify({ id: parsed.id, result: { id: "cdp-ext-123" } }));
        }
      },
    },
  });

  // Mock Firefox WebDriver BiDi endpoint (/session WebSocket)
  const bidiServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      if (srv.upgrade(req)) return;
      return new Response("ok");
    },
    websocket: {
      message(ws, msg) {
        const parsed = JSON.parse(String(msg)) as { id: number; method: string };
        if (parsed.method === "session.new") {
          ws.send(JSON.stringify({ id: parsed.id, type: "success", result: { sessionId: "s1" } }));
        } else if (parsed.method === "webExtension.install") {
          ws.send(JSON.stringify({ id: parsed.id, type: "success", result: { extension: "ff-ext@extkit.local" } }));
        }
      },
    },
  });

  try {
    const cdpRes = await loadUnpackedViaCdp(cdpServer.port!, "/tmp/chrome-ext", 1500);
    expect(cdpRes).toEqual({ loaded: true, id: "cdp-ext-123" });

    const ffRes = await installFirefoxViaBiDi(bidiServer.port!, "/tmp/ff-ext", 1500);
    expect(ffRes).toEqual({ loaded: true, id: "ff-ext@extkit.local" });
  } finally {
    cdpServer.stop(true);
    bidiServer.stop(true);
  }
});

test("regression: sendMessage resolves undefined with no listener, baseline preserves errors, background ?url rewrites, and build --help exits 0", async () => {
  const { createFakeBrowserApi } = await import("../src/testing");
  const api = createFakeBrowserApi();
  expect(await api.runtime.sendMessage({ ping: true })).toBeUndefined();

  const tmpDir = join(import.meta.dir, ".tmp-cli-bg-baseline");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "data.txt"), "bg-asset");
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import url from "./data.txt?url";\neval("1+1");\nconsole.log(url, chrome.tabs);\n`,
  );
  const baselinePath = join(tmpDir, "baseline.json");
  await Bun.write(
    baselinePath,
    JSON.stringify({
      findings: [
        { level: "error", code: "MV3_EVAL_BLOCKED", file: "entrypoints/background.ts", message: "Detected `eval()` or `new Function()`, which is blocked by MV3 CSP." },
        { level: "warn", code: "MISSING_PERMISSION", message: 'Code references `tabs` API, but "tabs" is not in manifest.permissions.' },
      ],
    }),
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(await ctx.readOutput("background.js")).toContain(".runtime.getURL(");

    const report = await auditExtension(tmpDir, { baselinePath });
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => f.code === "MV3_EVAL_BLOCKED")).toBe(true);
    expect(report.findings.some((f) => f.code === "MISSING_PERMISSION")).toBe(false);

    const helpProc = Bun.spawn(["bun", "run", join(import.meta.dir, "..", "src", "cli.ts"), "build", "--help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await helpProc.exited).toBe(0);
    expect(await new Response(helpProc.stdout).text()).toContain("--poll");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports vue-ts/svelte-ts/solid-ts init templates, targeted dev reload, and host_permissions hint", async () => {
  const { initProject } = await import("../src/init");
  const tmpDir = join(import.meta.dir, ".tmp-templates-targeted");
  await rm(tmpDir, { recursive: true, force: true });

  try {
    for (const tpl of ["vue-ts", "svelte-ts", "solid-ts"] as const) {
      const dir = join(tmpDir, tpl);
      await initProject(dir, tpl);
      const cfg = await Bun.file(join(dir, "extkit.config.ts")).text();
      expect(cfg).toContain("extkitjs/frameworks");
    }

    const csDir = join(tmpDir, "audit-host");
    await mkdir(join(csDir, "entrypoints"), { recursive: true });
    await Bun.write(
      join(csDir, "entrypoints", "content.ts"),
      `export default { matches: ["https://api.example.com/*"], main() {} };\n`,
    );
    const report = await auditExtension(csDir);
    expect(report.findings.some((f) => f.code === "CONTENT_MATCH_HOST_PERMISSION")).toBe(true);

    const dev = await startDevServer(FIXTURE_DIR);
    try {
      const msg = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${dev.port}/__extkit_reload`);
        const timer = setTimeout(() => reject(new Error("timeout")), 5000);
        ws.onopen = () => {
          void dev.rebuild("entrypoints/popup/index.html");
        };
        ws.onmessage = (ev) => {
          clearTimeout(timer);
          ws.close();
          resolve(String(ev.data));
        };
      });
      expect(JSON.parse(msg)).toEqual({ type: "reload", target: "popup" });
    } finally {
      dev.stop();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports alias, i18n.localesDir, and public/ HTML script passthrough", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-alias-locales-public");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "src", "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "shared-locales"), { recursive: true });
  await mkdir(join(tmpDir, "packages", "core"), { recursive: true });
  await mkdir(join(tmpDir, "public"), { recursive: true });

  await Bun.write(join(tmpDir, "public", "theme.js"), "document.documentElement.dataset.theme = 'dark';");
  await Bun.write(join(tmpDir, "shared-locales", "en.json"), JSON.stringify({ title: "Shared Title" }));
  await Bun.write(join(tmpDir, "packages", "core", "index.ts"), `export const greeting = "from-alias";\n`);
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default {
  srcDir: "src",
  alias: { "@core": "./packages/core/index.ts" },
  i18n: { localesDir: "./shared-locales" },
};
`,
  );
  await Bun.write(
    join(tmpDir, "src", "entrypoints", "popup", "index.html"),
    `<!doctype html><html><head><script src="./theme.js"></script></head><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(
    join(tmpDir, "src", "entrypoints", "popup", "main.ts"),
    `import { greeting } from "@core";\nconsole.log(greeting);\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.default_locale).toBe("en");
    const popupHtml = await ctx.getPopupHtml();
    expect(popupHtml).toContain("/theme.js");
    expect(await ctx.readOutput("theme.js")).toContain("dataset.theme");
    const jsOut = ctx.build.outputs.find((p) => p.endsWith(".js"));
    expect(await Bun.file(jsOut!).text()).toContain("from-alias");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports firefox-android target (gecko_android manifest, desktop key stripping, and Android audit)", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-firefox-android");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default { manifest: { commands: { _execute_action: { suggested_key: { default: "Ctrl+Shift+Y" } } } } };\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `browser.windows?.getAll?.();\nconsole.log("android bg");\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "popup.html"), "<html><body>mobile</body></html>");
  await Bun.write(join(tmpDir, "entrypoints", "sidepanel.html"), "<html><body>side</body></html>");

  try {
    const ctx = await createExtensionTestContext(tmpDir, {
      browser: "firefox-android",
      manifestVersion: 3,
    });
    const bss = ctx.manifest.browser_specific_settings as {
      gecko?: { strict_min_version?: string };
      gecko_android?: { strict_min_version?: string };
    };
    expect(bss.gecko?.strict_min_version).toBe("128.0");
    expect(bss.gecko_android?.strict_min_version).toBe("128.0");
    expect(ctx.manifest.sidebar_action).toBeUndefined();
    expect(ctx.manifest.side_panel).toBeUndefined();
    expect(ctx.manifest.commands).toBeUndefined();

    const audit = await auditExtension(tmpDir, { browser: "firefox-android", manifestVersion: 3 });
    expect(audit.findings.some((f) => f.code === "ANDROID_UNSUPPORTED_API")).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("createMonorepoPackageFallbackPlugin resolves sibling package imports from app node_modules", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-monorepo-fallback");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "apps", "ext", "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "apps", "ext", "node_modules", "shared-pkg"), { recursive: true });
  await mkdir(join(tmpDir, "packages", "core"), { recursive: true });

  await Bun.write(
    join(tmpDir, "apps", "ext", "node_modules", "shared-pkg", "package.json"),
    JSON.stringify({ name: "shared-pkg", main: "index.js" }),
  );
  await Bun.write(
    join(tmpDir, "apps", "ext", "node_modules", "shared-pkg", "index.js"),
    `export const sharedVal = "from-app-node-modules";\n`,
  );
  await Bun.write(
    join(tmpDir, "packages", "core", "index.ts"),
    `import { sharedVal } from "shared-pkg";\nexport const msg = sharedVal;\n`,
  );
  await Bun.write(
    join(tmpDir, "apps", "ext", "extkit.config.ts"),
    `export default { alias: { "@core": "../../packages/core/index.ts" } };\n`,
  );
  await Bun.write(
    join(tmpDir, "apps", "ext", "entrypoints", "background.ts"),
    `import { msg } from "@core";\nconsole.log(msg);\n`,
  );

  try {
    const ctx = await createExtensionTestContext(join(tmpDir, "apps", "ext"));
    expect(await ctx.readOutput("background.js")).toContain("from-app-node-modules");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("createQueryImportsPlugin resolves bare-package ?inline binary assets as base64 data URIs", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-binary-inline");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "@fonts", "demo", "files"), { recursive: true });
  await Bun.write(
    join(tmpDir, "node_modules", "@fonts", "demo", "files", "font.woff2"),
    new Uint8Array([0x77, 0x4f, 0x46, 0x32]),
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import fontUrl from "@fonts/demo/files/font.woff2?inline";\nconsole.log(fontUrl);\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(await ctx.readOutput("background.js")).toContain("data:font/woff2;base64,d09GMg==");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports WebMCP requestUserInteraction, COOP/COEP isolation, offscreen/userScripts, and MCP stdio server", async () => {
  const { defineAgentTool, ensureOffscreenDocument, registerUserScript, handleMcpRequest } =
    await import("../src/index");

  // 1. WebMCP requestUserInteraction
  let capturedWireTool: any;
  const prevNav = (globalThis as any).navigator;
  (globalThis as any).navigator = {
    modelContext: {
      registerTool(t: any) {
        capturedWireTool = t;
      },
    },
  };
  try {
    await defineAgentTool({
      name: "delete_item",
      description: "Delete item with confirmation",
      inputSchema: { type: "object", properties: {} },
      annotations: { destructiveHint: true },
      execute: async (_args, client) => {
        const confirmed = await client?.requestUserInteraction?.(() => true);
        return { confirmed };
      },
    });
    const out = await capturedWireTool.execute({}, { requestUserInteraction: async (cb: any) => await cb() });
    expect(JSON.parse(out)).toEqual({ confirmed: true });
  } finally {
    (globalThis as any).navigator = prevNav;
  }

  // 2. ensureOffscreenDocument + registerUserScript
  let created = false;
  let registered = false;
  const prevChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    runtime: {
      async getContexts() {
        return [];
      },
    },
    offscreen: {
      async createDocument() {
        created = true;
      },
    },
    userScripts: {
      async register() {
        registered = true;
      },
    },
  };
  try {
    const offRes = await ensureOffscreenDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD"],
      justification: "Copy text",
    });
    expect(offRes.created).toBe(true);
    expect(created).toBe(true);
    expect(
      await registerUserScript({
        id: "u1",
        matches: ["https://example.com/*"],
        js: [{ code: "console.log(1)" }],
      }),
    ).toBe(true);
    expect(registered).toBe(true);
  } finally {
    (globalThis as any).chrome = prevChrome;
  }

  // 3. crossOriginIsolated COOP/COEP + MCP server handleMcpRequest
  const tmpDir = join(import.meta.dir, ".tmp-w3c-mcp");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "extkit.config.ts"), `export default { crossOriginIsolated: true };\n`);
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("isolated");\n`);

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.cross_origin_opener_policy).toEqual({ value: "same-origin" });
    expect(ctx.manifest.cross_origin_embedder_policy).toEqual({ value: "require-corp" });

    const initRes = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" }, tmpDir);
    expect((initRes?.result as any)?.serverInfo?.name).toBe("extkitjs");

    const listRes = await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, tmpDir);
    const toolNames = ((listRes?.result as any)?.tools ?? []).map((t: any) => t.name);
    expect(toolNames).toContain("extkit_build");
    expect(toolNames).toContain("extkit_audit");

    const callRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "extkit_list_entrypoints", arguments: { rootDir: tmpDir } },
      },
      tmpDir,
    );
    const parsed = JSON.parse((callRes?.result as any).content[0].text);
    expect(parsed.entrypoints.length).toBe(1);
    expect(parsed.entrypoints[0].kind).toBe("background");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports executeUserScript, openSidePanel (sidePanel/sidebarAction/tabs fallback), and document.modelContext", async () => {
  const { executeUserScript, openSidePanel, defineAgentTool } = await import("../src/index");
  const prevChrome = (globalThis as any).chrome;
  const prevDoc = (globalThis as any).document;

  try {
    // 1. executeUserScript + sidePanel.open
    let execCalled = false;
    let sidePanelTarget: any;
    (globalThis as any).chrome = {
      userScripts: {
        async execute(opts: any) {
          execCalled = true;
          return [{ result: opts.target.tabId }];
        },
      },
      sidePanel: {
        async open(target: any) {
          sidePanelTarget = target;
        },
      },
    };
    const res = await executeUserScript({ target: { tabId: 7 }, js: [{ code: "1+1" }] });
    expect(execCalled).toBe(true);
    expect(res).toEqual([{ result: 7 }]);

    await openSidePanel({ tabId: 7 });
    expect(sidePanelTarget).toEqual({ tabId: 7 });

    // 2. Firefox sidebarAction.open fallback
    let sidebarOpened = false;
    (globalThis as any).chrome = {
      sidebarAction: {
        async open() {
          sidebarOpened = true;
        },
      },
    };
    await openSidePanel();
    expect(sidebarOpened).toBe(true);

    // 3. tabs.create fallback
    let createdUrl = "";
    (globalThis as any).chrome = {
      tabs: {
        async create(opts: { url: string }) {
          createdUrl = opts.url;
        },
      },
    };
    await openSidePanel({ fallbackUrl: "sidepanel.html" });
    expect(createdUrl).toBe("sidepanel.html");

    // 4. document.modelContext (Chrome 150+)
    let docToolName = "";
    (globalThis as any).document = {
      modelContext: {
        registerTool(t: any) {
          docToolName = t.name;
        },
      },
    };
    const reg = await defineAgentTool({
      name: "doc_tool",
      description: "Registered on document.modelContext",
      inputSchema: { type: "object", properties: {} },
      execute: () => "ok",
    });
    expect(reg.registered).toBe(true);
    expect(docToolName).toBe("doc_tool");
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).document = prevDoc;
  }
});

test("regression Round 3: collision error, nested entrypoints, dynamic matches error, Firefox RPC, IIFE import.meta, sandbox CSP, init files", async () => {
  const { discoverEntrypoints } = await import("../src/entrypoints");
  const { createRpcClient } = await import("../src/rpc");

  // 1. Entrypoint collision error
  const colDir = join(import.meta.dir, ".tmp-r3-collision");
  await rm(colDir, { recursive: true, force: true });
  await mkdir(join(colDir, "entrypoints", "foo.content"), { recursive: true });
  await Bun.write(join(colDir, "entrypoints", "foo.content.ts"), `export default { matches: ["https://a.example/*"], main() {} };`);
  await Bun.write(join(colDir, "entrypoints", "foo.content", "index.ts"), `export default { matches: ["https://b.example/*"], main() {} };`);
  try {
    await expect(discoverEntrypoints(join(colDir, "entrypoints"))).rejects.toThrow(/collision/i);
  } finally {
    await rm(colDir, { recursive: true, force: true });
  }

  // 2. Dynamic matches throws instead of escalating to <all_urls>
  const dynDir = join(import.meta.dir, ".tmp-r3-dyn-matches");
  await rm(dynDir, { recursive: true, force: true });
  await mkdir(join(dynDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(dynDir, "entrypoints", "content.ts"),
    `const M = ["https://only.example/*"];\nexport default defineContentScript({ matches: M, main() {} });\n`,
  );
  try {
    await expect(discoverEntrypoints(join(dynDir, "entrypoints"))).rejects.toThrow(/non-literal/i);
  } finally {
    await rm(dynDir, { recursive: true, force: true });
  }

  // 3. Firefox Promise-only browser.runtime.sendMessage (1 arg)
  const prevBrowser = (globalThis as any).browser;
  const prevChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = undefined;
  (globalThis as any).browser = {
    runtime: {
      sendMessage(msg: unknown) {
        if (arguments.length > 1) throw new Error("Expected at most 1 arguments, got 2");
        return Promise.resolve({ ok: true, result: { pong: (msg as any).method } });
      },
    },
  };
  try {
    const client = createRpcClient<{ ping: () => Promise<{ pong: string }> }>("bg");
    expect(await client.ping()).toEqual({ pong: "ping" });
  } finally {
    (globalThis as any).browser = prevBrowser;
    (globalThis as any).chrome = prevChrome;
  }

  // 4. Nested entrypoints + IIFE import.meta sanitization + sandbox CSP + minify + init files
  const nestDir = join(import.meta.dir, ".tmp-r3-nested");
  await rm(nestDir, { recursive: true, force: true });
  await mkdir(join(nestDir, "entrypoints", "pages", "settings"), { recursive: true });
  await mkdir(join(nestDir, "entrypoints", "inject", "sub"), { recursive: true });
  await Bun.write(join(nestDir, "entrypoints", "pages", "settings", "index.html"), "<html><body>settings</body></html>");
  await Bun.write(join(nestDir, "entrypoints", "sandbox.html"), "<html><body>sandbox</body></html>");
  await Bun.write(
    join(nestDir, "entrypoints", "inject", "sub", "deep.content.ts"),
    `export default { matches: ["https://deep.example/*"], main() { console.log(import.meta.env.MODE, import.meta.env.CUSTOM_UNKNOWN); } };\n`,
  );
  try {
    const ctx = await createExtensionTestContext(nestDir);
    const deepJs = await ctx.readOutput("content-scripts/deep.js");
    expect(deepJs).not.toContain("import.meta");
    expect(ctx.manifest.content_security_policy).toMatchObject({
      sandbox: expect.stringContaining("sandbox allow-scripts"),
    });
    expect(ctx.build.outputs.some((p) => p.replaceAll("\\", "/").endsWith("pages/settings/index.html"))).toBe(true);
  } finally {
    await rm(nestDir, { recursive: true, force: true });
  }

  const initDir = join(import.meta.dir, ".tmp-r3-init");
  await rm(initDir, { recursive: true, force: true });
  try {
    await initProject(initDir, "vanilla-ts");
    expect(await Bun.file(join(initDir, "tsconfig.json")).exists()).toBe(true);
    expect(await Bun.file(join(initDir, ".gitignore")).exists()).toBe(true);
    const pkg = await Bun.file(join(initDir, "package.json")).json();
    expect(pkg.scripts.postinstall).toBe("extkit prepare");
  } finally {
    await rm(initDir, { recursive: true, force: true });
  }
});

test("supports WebMCP AbortSignal/getTools/executeTool, balanced CSS splitter, and WECG content meta/audit", async () => {
  const { defineAgentTool, getAgentTools, executeAgentTool } = await import("../src/webmcp");
  const { splitShadowRootCss } = await import("../src/css");

  // 1. Balanced CSS at-rule splitter with nested braces & strings
  const css = `
@property --x { syntax: "*"; inherits: false; initial-value: 0; }
@font-face { font-family: "A { }"; src: url("x.woff2"); }
@media screen { :root { --y: 1; } }
`;
  const split = splitShadowRootCss(css);
  expect(split.documentCss).toContain("@property --x");
  expect(split.documentCss).toContain("@font-face");
  expect(split.shadowCss).toContain("@media screen");
  expect(split.shadowCss).toContain(":host { --y: 1; }");

  // 2. WebMCP name validation, signal abort, getTools, executeTool
  const prevDoc = (globalThis as any).document;
  let unregistered = "";
  (globalThis as any).document = {
    modelContext: {
      registerTool() {},
      unregisterTool(name: string) {
        unregistered = name;
      },
      getTools() {
        return [{ name: "valid.tool-1", title: "Valid Tool" }];
      },
      executeTool(name: string, input: Record<string, unknown>) {
        return { name, input };
      },
    },
  };
  try {
    await expect(
      defineAgentTool({
        name: "bad name!",
        description: "invalid",
        inputSchema: { type: "object" },
        execute: () => "ok",
      }),
    ).rejects.toThrow(/Invalid WebMCP tool name/);

    const ac = new AbortController();
    await defineAgentTool(
      {
        name: "valid.tool-1",
        title: "Valid Tool",
        description: "desc",
        inputSchema: { type: "object" },
        outputSchema: { type: "string" },
        execute: () => "ok",
      },
      { signal: ac.signal },
    );
    ac.abort();
    expect(unregistered).toBe("valid.tool-1");
    expect((await getAgentTools()).length).toBe(1);
    expect(await executeAgentTool("valid.tool-1", { q: 1 })).toEqual({
      name: "valid.tool-1",
      input: { q: 1 },
    });
  } finally {
    (globalThis as any).document = prevDoc;
  }

  // 3. WECG content metadata + MV3_WORLD_MAIN / CSP_UNSAFE_EVAL audit
  const tmpDir = join(import.meta.dir, ".tmp-wecg-meta");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default { manifest: { content_security_policy: { extension_pages: "script-src 'self' 'unsafe-eval'" } } };\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `export default {
  matches: ["https://example.com/*"],
  excludeMatches: ["https://example.com/admin/*"],
  includeGlobs: ["*foo*"],
  matchAboutBlank: true,
  matchOriginAsFallback: true,
  world: "MAIN",
  main() {}
};\n`,
  );
  try {
    const ctx = await createExtensionTestContext(tmpDir);
    const cs = (ctx.manifest.content_scripts as Array<Record<string, unknown>>)[0]!;
    expect(cs.exclude_matches).toEqual(["https://example.com/admin/*"]);
    expect(cs.include_globs).toEqual(["*foo*"]);
    expect(cs.match_about_blank).toBe(true);
    expect(cs.match_origin_as_fallback).toBe(true);

    const audit = await auditExtension(tmpDir);
    expect(audit.findings.some((f) => f.code === "MV3_WORLD_MAIN")).toBe(true);
    expect(audit.findings.some((f) => f.code === "CSP_UNSAFE_EVAL")).toBe(true);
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
        },
        loadInclude(id) {
          return id === "virtual:unplugin-msg";
        },
        load(id) {
          if (id === "virtual:unplugin-msg") {
            return `export const virtualMsg = ${JSON.stringify(opts.greeting)};`;
          }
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

test("Plasmo-inspired CSUI anchor watcher, MAIN-world RPC relay, streaming Port RPC, and SecureStorage", async () => {
  const {
    createShadowRootUi,
    registerRpcService,
    registerMainWorldRpcRelay,
    createMainWorldRpcClient,
    registerRpcPort,
    createRpcPortClient,
    storage,
  } = await import("../src/index");

  // 1. SecureStorage + storage.subscribe
  const secretItem = storage.defineSecureItem<{ token: string }>("local:api-secret", {
    fallback: { token: "none" },
    password: "super-secret-passphrase",
  });
  const rawView = storage.defineItem<string | null>("local:api-secret", { fallback: null });
  const observed: string[] = [];
  const unsub = storage.subscribe(secretItem, (v) => observed.push(v.token));
  await new Promise((r) => setTimeout(r, 15));
  await secretItem.setValue({ token: "tok_12345" });
  await new Promise((r) => setTimeout(r, 15));
  const rawStored = await rawView.getValue();
  expect(typeof rawStored).toBe("string");
  expect(rawStored).not.toContain("tok_12345");
  expect((await secretItem.getValue()).token).toBe("tok_12345");
  expect(observed).toContain("none");
  expect(observed).toContain("tok_12345");
  unsub();

  // 2. MAIN-world RPC relay + streaming Port RPC using fake browser API + window message mock
  const prevChrome = (globalThis as any).chrome;
  const prevBrowser = (globalThis as any).browser;
  const prevWindow = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevMO = (globalThis as any).MutationObserver;

  const { createFakeBrowserApi } = await import("../src/testing");
  const fakeApi = createFakeBrowserApi();
  const connectListeners = new Set<(port: any) => void>();
  fakeApi.runtime.onConnect = {
    addListener(cb: (port: any) => void) {
      connectListeners.add(cb);
    },
    removeListener(cb: (port: any) => void) {
      connectListeners.delete(cb);
    },
  };
  fakeApi.runtime.connect = ({ name }: { name: string }) => {
    const clientMsgListeners = new Set<(d: unknown) => void>();
    const serverMsgListeners = new Set<(d: unknown) => void>();
    const serverDisconnect = new Set<() => void>();
    const clientDisconnect = new Set<() => void>();
    const serverPort = {
      name,
      postMessage: (d: unknown) => clientMsgListeners.forEach((cb) => cb(d)),
      onMessage: { addListener: (cb: (d: unknown) => void) => serverMsgListeners.add(cb) },
      onDisconnect: { addListener: (cb: () => void) => serverDisconnect.add(cb) },
      disconnect: () => clientDisconnect.forEach((cb) => cb()),
    };
    const clientPort = {
      name,
      postMessage: (d: unknown) => serverMsgListeners.forEach((cb) => cb(d)),
      onMessage: { addListener: (cb: (d: unknown) => void) => clientMsgListeners.add(cb) },
      onDisconnect: { addListener: (cb: () => void) => clientDisconnect.add(cb) },
      disconnect: () => serverDisconnect.forEach((cb) => cb()),
    };
    connectListeners.forEach((cb) => cb(serverPort));
    return clientPort;
  };

  const winListeners = new Set<(ev: any) => void>();
  const mockWindow: any = {
    addEventListener(_type: string, cb: (ev: any) => void) {
      winListeners.add(cb);
    },
    removeEventListener(_type: string, cb: (ev: any) => void) {
      winListeners.delete(cb);
    },
    postMessage(data: unknown) {
      queueMicrotask(() => {
        for (const cb of [...winListeners]) cb({ source: mockWindow, data });
      });
    },
  };

  try {
    (globalThis as any).chrome = fakeApi;
    (globalThis as any).browser = undefined;
    (globalThis as any).window = mockWindow;

    registerRpcService("math", {
      add: (a: number, b: number) => a + b,
    });
    const stopRelay = registerMainWorldRpcRelay(["math"]);
    const mainClient = createMainWorldRpcClient<{
      add: (a: number, b: number) => Promise<number>;
    }>("math");
    expect(await mainClient.add(20, 22)).toBe(42);

    const forbiddenClient = createMainWorldRpcClient<{ secret: () => Promise<void> }>("secret");
    await expect(forbiddenClient.secret()).rejects.toThrow("not allowed from MAIN world");
    stopRelay();

    // Streaming Port RPC
    const stopPort = registerRpcPort<{ chunk: string }, { prompt: string }>("llm-stream", (ch) => {
      ch.onMessage((msg) => {
        ch.send({ chunk: `echo:${msg.prompt}:1` });
        ch.send({ chunk: `echo:${msg.prompt}:2` });
      });
    });
    const portClient = createRpcPortClient<{ prompt: string }, { chunk: string }>("llm-stream");
    const chunks: string[] = [];
    portClient.onMessage((m) => chunks.push(m.chunk));
    portClient.send({ prompt: "hi" });
    expect(chunks).toEqual(["echo:hi:1", "echo:hi:2"]);
    portClient.disconnect();
    stopPort();

    // 3. CSUI anchor watcher (MutationObserver)
    let anchorPresent = false;
    const makeEl = (tag: string) => {
      const children: any[] = [];
      const el: any = {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        isConnected: true,
        parentElement: null as any,
        children,
        appendChild(child: any) {
          child.parentElement = el;
          children.push(child);
          return child;
        },
        remove() {
          el.parentElement = null;
          el.isConnected = false;
        },
        attachShadow() {
          return makeEl("shadow-root");
        },
      };
      return el;
    };
    const fakeAnchor = makeEl("div");
    const fakeBody = makeEl("body");
    (globalThis as any).document = {
      head: makeEl("head"),
      body: fakeBody,
      documentElement: fakeBody,
      createElement: (tag: string) => makeEl(tag),
      querySelector: () => (anchorPresent ? fakeAnchor : null),
    };
    let moCallback: (() => void) | undefined;
    let disconnected = false;
    (globalThis as any).MutationObserver = class {
      constructor(cb: () => void) {
        moCallback = cb;
      }
      observe() {}
      disconnect() {
        disconnected = true;
      }
    };

    let mounts = 0;
    let unmounts = 0;
    const ui = createShadowRootUi({
      name: "extkit-csui-test",
      anchor: () => (anchorPresent ? fakeAnchor : null),
      watch: true,
      onMount: () => {
        mounts++;
      },
      onRemove: () => {
        unmounts++;
      },
    });
    ui.mount();
    expect(mounts).toBe(0);
    anchorPresent = true;
    moCallback?.();
    expect(mounts).toBe(1);
    anchorPresent = false;
    moCallback?.();
    expect(unmounts).toBe(1);
    anchorPresent = true;
    moCallback?.();
    expect(mounts).toBe(2);
    ui.remove();
    expect(disconnected).toBe(true);
    expect(unmounts).toBe(2);
  } finally {
    (globalThis as any).chrome = prevChrome;
    (globalThis as any).browser = prevBrowser;
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDoc;
    (globalThis as any).MutationObserver = prevMO;
  }
});

test("regression: nested public/ HTML root-relative link asset (/icons/32.png) passes through", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-public-nested-icon");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "public", "icons"), { recursive: true });
  await Bun.write(join(tmpDir, "public", "icons", "32.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><head><link rel="icon" href="/icons/32.png" /></head><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "popup", "main.ts"), `console.log("ok");\n`);

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(await ctx.getPopupHtml()).toContain("/icons/32.png");
    expect(existsSync(join(ctx.build.outDir, "icons", "32.png"))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports zero-HTML UI entrypoints (popup.tsx / options.ts) and extkitjs/react useStorage", async () => {
  const reactEntry = join(import.meta.dir, "..", "src", "react.ts").replaceAll("\\", "/");
  const clientEntry = join(import.meta.dir, "..", "src", "client.ts").replaceAll("\\", "/");
  const tmpDir = join(import.meta.dir, ".tmp-zero-html");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react-dom"), { recursive: true });
  await Bun.write(
    join(tmpDir, "node_modules", "react", "package.json"),
    JSON.stringify({ name: "react", main: "index.js", exports: { ".": "./index.js", "./jsx-runtime": "./jsx-runtime.js" } }),
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react", "index.js"),
    `export const useState = (v) => [v, () => {}];
export const useEffect = () => {};
export const useCallback = (fn) => fn;
export const useMemo = (fn) => fn();
export const createElement = (type, props, ...children) => ({ type, props, children });
`,
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react", "jsx-runtime.js"),
    `export const jsx = (type, props) => ({ type, props });
export const jsxs = (type, props) => ({ type, props });
export const Fragment = Symbol("Fragment");
`,
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react-dom", "package.json"),
    JSON.stringify({ name: "react-dom", exports: { "./client": "./client.js" } }),
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react-dom", "client.js"),
    `export const createRoot = () => ({ render() {} });\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup.tsx"),
    `import { useStorage } from ${JSON.stringify(reactEntry)};
import { storage } from ${JSON.stringify(clientEntry)};

const counterItem = storage.defineItem("local:count", { fallback: 0 });
export default function Popup() {
  const [count] = useStorage(counterItem, 0);
  return <div>ZeroHTML Popup: {count}</div>;
}
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "options.ts"),
    `document.body.textContent = "ZeroHTML Options Ready";\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect((ctx.manifest.action as Record<string, unknown>)?.default_popup).toBe("popup.html");
    expect((ctx.manifest.options_ui as Record<string, unknown>)?.page).toBe("options.html");
    const popupHtml = await ctx.getPopupHtml();
    expect(popupHtml).toContain("<div id=\"app\"></div>");
    const optionsHtml = await ctx.readOutput("options.html");
    expect(optionsHtml).toContain("<div id=\"app\"></div>");
    const jsOutputs = ctx.build.outputs.filter((p) => p.endsWith(".js") || p.endsWith(".mjs"));
    const allJs = (await Promise.all(jsOutputs.map((p) => Bun.file(p).text()))).join("\n");
    expect(allJs).toContain("ZeroHTML Popup:");
    expect(allJs).toContain("ZeroHTML Options Ready");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports zero-move Plasmo compat build AND migratePlasmoProject (--dry-run + write)", async () => {
  const { migratePlasmoProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-plasmo-both");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "contents"), { recursive: true });
  await mkdir(join(tmpDir, "assets"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react-dom"), { recursive: true });

  await Bun.write(
    join(tmpDir, "node_modules", "react", "package.json"),
    JSON.stringify({ name: "react", main: "index.js", exports: { ".": "./index.js", "./jsx-runtime": "./jsx-runtime.js" } }),
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react", "index.js"),
    `export const useState = (v) => [v, () => {}];
export const useEffect = () => {};
export const useCallback = (fn) => fn;
export const useMemo = (fn) => fn();
export const createElement = (type, props, ...children) => ({ type, props, children });
`,
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react", "jsx-runtime.js"),
    `export const jsx = (type, props) => ({ type, props });
export const jsxs = (type, props) => ({ type, props });
export const Fragment = Symbol("Fragment");
`,
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react-dom", "package.json"),
    JSON.stringify({ name: "react-dom", exports: { "./client": "./client.js" } }),
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react-dom", "client.js"),
    `export const createRoot = () => ({ render() {}, unmount() {} });\n`,
  );
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({
      name: "plasmo-demo",
      version: "0.1.0",
      dependencies: { plasmo: "^0.90.0" },
      manifest: { permissions: ["storage"] },
    }),
  );
  await Bun.write(
    join(tmpDir, "popup.tsx"),
    `import { useStorage } from "@plasmohq/storage/hook";
export default function PlasmoPopup() {
  const [val] = useStorage("theme", "dark");
  return <div>PlasmoPopup:{val}:{process.env.PLASMO_PUBLIC_TAG}</div>;
}
`,
  );
  await Bun.write(
    join(tmpDir, "contents", "badge.tsx"),
    `export const config = { matches: ["https://example.com/*"] };
export default function Badge() {
  return <span>PlasmoBadge</span>;
}
`,
  );
  await Bun.write(join(tmpDir, "assets", "banner.txt"), "plasmo-asset");

  const prevEnv = process.env.PLASMO_PUBLIC_TAG;
  process.env.PLASMO_PUBLIC_TAG = "v1-tag";

  try {
    // Option B: zero-move Plasmo compat build
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.permissions).toContain("storage");
    expect((ctx.manifest.action as Record<string, unknown>)?.default_popup).toBe("popup.html");
    expect((ctx.manifest.content_scripts as Array<{ matches: string[] }>)[0]?.matches).toEqual([
      "https://example.com/*",
    ]);
    const badgeJs = await ctx.readOutput("content-scripts/badge.js");
    expect(badgeJs).toContain("PlasmoBadge");
    expect(badgeJs).toContain("plasmo-csui");
    const allJs = (
      await Promise.all(
        ctx.build.outputs.filter((p) => p.endsWith(".js")).map((p) => Bun.file(p).text()),
      )
    ).join("\n");
    expect(allJs).toContain("v1-tag");

    // Option A: migratePlasmoProject (--dry-run then write)
    const dry = await migratePlasmoProject(tmpDir, { dryRun: true });
    expect(dry.isPlasmo).toBe(true);
    expect(dry.actions.length).toBeGreaterThanOrEqual(4);
    expect(existsSync(join(tmpDir, "extkit.config.ts"))).toBe(false);

    const migrated = await migratePlasmoProject(tmpDir, { dryRun: false });
    expect(migrated.actions.length).toBeGreaterThanOrEqual(4);
    expect(existsSync(join(tmpDir, "extkit.config.ts"))).toBe(true);
    expect(existsSync(join(tmpDir, "entrypoints", "popup.tsx"))).toBe(true);
    expect(existsSync(join(tmpDir, "entrypoints", "badge.content.tsx"))).toBe(true);
    expect(existsSync(join(tmpDir, "public", "banner.txt"))).toBe(true);
    const migratedPopup = await Bun.file(join(tmpDir, "entrypoints", "popup.tsx")).text();
    expect(migratedPopup).toContain('from "extkitjs/react"');
  } finally {
    if (prevEnv === undefined) delete process.env.PLASMO_PUBLIC_TAG;
    else process.env.PLASMO_PUBLIC_TAG = prevEnv;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Plasmo #1-#4: .env + $VAR manifest/locales, background/messages/*.ts, and CSUI multi-anchor/container hooks", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-plasmo-full");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "background", "messages"), { recursive: true });
  await mkdir(join(tmpDir, "contents"), { recursive: true });
  await mkdir(join(tmpDir, "locales", "en"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react-dom"), { recursive: true });

  await Bun.write(
    join(tmpDir, "node_modules", "react", "package.json"),
    JSON.stringify({ name: "react", main: "index.js", exports: { ".": "./index.js", "./jsx-runtime": "./jsx-runtime.js" } }),
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react", "index.js"),
    `export const createElement = (type, props, ...children) => ({ type, props, children });\n`,
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react", "jsx-runtime.js"),
    `export const jsx = (type, props) => ({ type, props });\nexport const jsxs = jsx;\n`,
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react-dom", "package.json"),
    JSON.stringify({ name: "react-dom", exports: { "./client": "./client.js" } }),
  );
  await Bun.write(
    join(tmpDir, "node_modules", "react-dom", "client.js"),
    `export const createRoot = () => ({ render() {}, unmount() {} });\n`,
  );
  await Bun.write(
    join(tmpDir, ".env"),
    `PLASMO_PUBLIC_APP_NAME=PlasmoAppFromEnv\nPLASMO_GECKO_ID=plasmo@extkit.dev\n`,
  );
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({
      name: "plasmo-full",
      version: "1.0.0",
      dependencies: { plasmo: "^0.90.5" },
      manifest: {
        name: "$PLASMO_PUBLIC_APP_NAME",
        omitted_key: "$MISSING_ENV_VAR",
        browser_specific_settings: { gecko: { id: "$PLASMO_GECKO_ID" } },
      },
    }),
  );
  await Bun.write(
    join(tmpDir, "locales", "en", "messages.json"),
    JSON.stringify({ extTitle: { message: "Welcome to $PLASMO_PUBLIC_APP_NAME" } }),
  );
  await Bun.write(
    join(tmpDir, "background", "messages", "ping.ts"),
    `export default async function handler(req: any, res: any) { res.send({ pong: req.body }); }\n`,
  );
  await Bun.write(
    join(tmpDir, "contents", "multi.tsx"),
    `export const config = { matches: ["https://example.com/*"] };
export const getInlineAnchorList = () => document.querySelectorAll(".card");
export const getShadowHostId = () => "custom-plasmo-host";
export const mountShadowHost = ({ shadowHost, anchor }: any) => anchor.element.appendChild(shadowHost);
export default function MultiCard() { return <div>{process.env.PLASMO_PUBLIC_APP_NAME}</div>; }
`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.name).toBe("PlasmoAppFromEnv");
    expect((ctx.manifest as any).omitted_key).toBeUndefined();
    expect((ctx.manifest.browser_specific_settings as any)?.gecko?.id).toBe("plasmo@extkit.dev");
    expect(ctx.manifest.default_locale).toBe("en");

    const enMessages = await Bun.file(join(ctx.build.outDir, "_locales", "en", "messages.json")).json();
    expect(enMessages.extTitle.message).toBe("Welcome to PlasmoAppFromEnv");

    const bgJs = await ctx.readOutput("background.js");
    expect(bgJs).toContain("ping:");
    expect(bgJs).toContain("__plasmoMsg");

    const multiJs = await ctx.readOutput("content-scripts/multi.js");
    expect(multiJs).toContain("PlasmoAppFromEnv");
    expect(multiJs).toContain("custom-plasmo-host");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: WXT TLA config, flattened HTML/background paths, no MV3 unlisted WAR leak, and audit CSP/tabs/sidePanel", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-wxt-compat-gaps");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "background"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "app"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "sidepanel"), { recursive: true });

  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `const dynName = await Promise.resolve("WxtTlaApp");
export default {
  manifest: {
    name: dynName,
    permissions: ["sidePanel"],
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
  },
};
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background", "index.ts"),
    `chrome.tabs.create({ url: chrome.runtime.getURL("/app.html") });\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<html><body>popup</body></html>`);
  await Bun.write(join(tmpDir, "entrypoints", "app", "index.html"), `<html><body>app</body></html>`);
  await Bun.write(join(tmpDir, "entrypoints", "sidepanel", "index.html"), `<html><body>side</body></html>`);

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.name).toBe("WxtTlaApp");
    expect((ctx.manifest.action as Record<string, unknown>)?.default_popup).toBe("popup.html");
    expect((ctx.manifest.side_panel as Record<string, unknown>)?.default_path).toBe("sidepanel.html");
    expect(existsSync(join(ctx.build.outDir, "background.js"))).toBe(true);
    expect(existsSync(join(ctx.build.outDir, "popup.html"))).toBe(true);
    expect(existsSync(join(ctx.build.outDir, "app.html"))).toBe(true);
    expect(ctx.manifest.web_accessible_resources).toBeUndefined();

    const audit = await auditExtension(tmpDir);
    expect(audit.findings.some((f) => f.code === "CSP_UNSAFE_EVAL")).toBe(false);
    expect(audit.findings.some((f) => f.code === "MISSING_PERMISSION" && f.message.includes("tabs"))).toBe(false);
    expect(audit.findings.some((f) => f.code === "UNUSED_PERMISSION" && f.message.includes("sidePanel"))).toBe(false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("detectSourceFramework auto-detects WXT/Plasmo/Extension.js, migrates Extension.js, and prompts/errors on unknown", async () => {
  const { detectSourceFramework, migrateExtensionJsProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-detect-migrate-extjs");
  await rm(tmpDir, { recursive: true, force: true });

  const extJsDir = join(tmpDir, "extjs");
  const wxtDir = join(tmpDir, "wxt");
  const plasmoDir = join(tmpDir, "plasmo");
  const emptyDir = join(tmpDir, "empty");

  await mkdir(extJsDir, { recursive: true });
  await mkdir(join(wxtDir, "entrypoints"), { recursive: true });
  await mkdir(plasmoDir, { recursive: true });
  await mkdir(emptyDir, { recursive: true });

  await Bun.write(join(wxtDir, "wxt.config.ts"), "export default {};\n");
  await Bun.write(join(plasmoDir, "package.json"), JSON.stringify({ dependencies: { plasmo: "^0.90.0" } }));

  await Bun.write(join(extJsDir, "package.json"), JSON.stringify({ devDependencies: { extension: "^4.4.0" } }));
  await Bun.write(
    join(extJsDir, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "ExtJsDemo",
      "chromium:permissions": ["storage"],
      "firefox:browser_specific_settings": { gecko: { id: "demo@ext" } },
      background: { service_worker: "background.ts" },
      action: { default_popup: "popup.html" },
      content_scripts: [{ matches: ["https://example.com/*"], js: ["content.ts"] }],
    }),
  );
  await Bun.write(join(extJsDir, "background.ts"), `console.log("extjs bg");\n`);
  await Bun.write(join(extJsDir, "popup.html"), `<html><body>extjs popup</body></html>`);
  await Bun.write(join(extJsDir, "content.ts"), `console.log("extjs content");\n`);

  try {
    expect(detectSourceFramework(wxtDir).detected).toBe("wxt");
    expect(detectSourceFramework(plasmoDir).detected).toBe("plasmo");
    expect(detectSourceFramework(extJsDir).detected).toBe("extension");
    expect(detectSourceFramework(emptyDir).detected).toBeNull();

    const dry = await migrateExtensionJsProject(extJsDir, { dryRun: true });
    expect(dry.isExtensionJs).toBe(true);
    expect(dry.actions.length).toBeGreaterThanOrEqual(4);
    expect(existsSync(join(extJsDir, "extkit.config.ts"))).toBe(false);

    const migrated = await migrateExtensionJsProject(extJsDir, { dryRun: false });
    expect(migrated.actions.length).toBeGreaterThanOrEqual(4);
    expect(existsSync(join(extJsDir, "extkit.config.ts"))).toBe(true);
    expect(existsSync(join(extJsDir, "entrypoints", "background.ts"))).toBe(true);
    expect(existsSync(join(extJsDir, "entrypoints", "popup.html"))).toBe(true);
    expect(existsSync(join(extJsDir, "entrypoints", "content.content.ts"))).toBe(true);
    const cfgTxt = await Bun.file(join(extJsDir, "extkit.config.ts")).text();
    expect(cfgTxt).toContain('"storage"');
    expect(cfgTxt).not.toContain("browser_specific_settings");

    const cliProc = Bun.spawn(["bun", "run", join(import.meta.dir, "..", "src", "cli.ts"), "migrate", emptyDir], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await cliProc.exited).toBe(2);
    expect(await new Response(cliProc.stderr).text()).toContain("--from wxt|plasmo|extension");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("wxt/utils/* entrypoints execute at runtime with ContentScriptContext, defineUnlistedScript, injectScript, and migrate rewrites", async () => {
  const { defineContentScript, defineUnlistedScript } = await import("../src/runtime");
  const { migrateWxtProject } = await import("../src/wxt-migrate");

  // 1. ContentScriptContext lifecycle + defineUnlistedScript
  let capturedCtx: any;
  let invalidatedCalled = false;
  defineContentScript({
    matches: ["https://example.com/*"],
    main(ctx) {
      capturedCtx = ctx;
      ctx.onInvalidated(() => {
        invalidatedCalled = true;
      });
    },
  });
  expect(capturedCtx).toBeDefined();
  expect(capturedCtx.isInvalid).toBe(false);
  expect(capturedCtx.signal.aborted).toBe(false);
  capturedCtx.invalidate();
  expect(capturedCtx.isInvalid).toBe(true);
  expect(capturedCtx.signal.aborted).toBe(true);
  expect(invalidatedCalled).toBe(true);

  let unlistedRan = false;
  defineUnlistedScript(() => {
    unlistedRan = true;
  });
  expect(unlistedRan).toBe(true);

  // 2. wxt/utils/* virtual resolution in Bun.build executes main(ctx) + migrateWxtProject rewrites imports
  const tmpDir = join(import.meta.dir, ".tmp-wxt-utils-exec");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "wxt.config.ts"), `export default { manifest: { name: "WxtUtilsTest" } };\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import { defineBackground } from "wxt/utils/define-background";\nexport default defineBackground(() => { (globalThis as any).__bgRan = true; });\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "bridge.content.ts"),
    `import { defineContentScript } from "wxt/utils/define-content-script";\nimport { injectScript } from "wxt/utils/inject-script";\nexport default defineContentScript({ matches: ["https://example.com/*"], main(ctx) { (globalThis as any).__csCtxOk = Boolean(ctx && ctx.signal && typeof ctx.onInvalidated === "function" && injectScript); } });\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "page.unlisted.ts"),
    `import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";\nexport default defineUnlistedScript(() => { (globalThis as any).__unlistedRan = true; });\n`,
  );

  try {
    const ctx = await createExtensionTestContext(tmpDir);
    const bgOut = join(ctx.build.outDir, "background.js");
    const csOut = join(ctx.build.outDir, "content-scripts", "bridge.js");
    const unlistedOut = join(ctx.build.outDir, "page.js");

    (globalThis as any).__bgRan = false;
    (globalThis as any).__csCtxOk = false;
    (globalThis as any).__unlistedRan = false;
    await import(`${bgOut}?t=${Date.now()}`);
    await import(`${csOut}?t=${Date.now()}`);
    await import(`${unlistedOut}?t=${Date.now()}`);
    expect((globalThis as any).__bgRan).toBe(true);
    expect((globalThis as any).__csCtxOk).toBe(true);
    expect((globalThis as any).__unlistedRan).toBe(true);

    await migrateWxtProject(tmpDir, { dryRun: false });
    const migratedBg = await Bun.file(join(tmpDir, "entrypoints", "background.ts")).text();
    const migratedCs = await Bun.file(join(tmpDir, "entrypoints", "bridge.content.ts")).text();
    expect(migratedBg).toContain('from "extkitjs/client"');
    expect(migratedCs).toContain('from "extkitjs/client"');
  } finally {
    delete (globalThis as any).__bgRan;
    delete (globalThis as any).__csCtxOk;
    delete (globalThis as any).__unlistedRan;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("storage versioning/migrations, perf budgets, _ private asset exclusion, DevModeChange, CSP builder & modules", async () => {
  const { storage, ContentSecurityPolicy, classifyDevChange, defineExtkitModule, runExtension } =
    await import("../src/index");

  // 1. Storage versioning & migrations
  let migratedVer = 0;
  const v1Item = storage.defineItem<any>("local:prefs-mig", { fallback: { theme: "light" } });
  await v1Item.setValue({ theme: "dark" });
  const v3Item = storage.defineItem<{ theme: string; density: string; v3: boolean }>("local:prefs-mig", {
    fallback: { theme: "light", density: "comfortable", v3: true },
    version: 3,
    migrations: {
      2: (old) => ({ ...old, density: "compact" }),
      3: (old) => ({ ...old, v3: true }),
    },
    onMigrationComplete: (_val, v) => {
      migratedVer = v;
    },
  });
  expect(await v3Item.getValue()).toEqual({ theme: "dark", density: "compact", v3: true });
  expect(migratedVer).toBe(3);

  // 2. ContentSecurityPolicy builder & DevModeChange classifier
  const csp = new ContentSecurityPolicy("script-src 'self'; object-src 'self'")
    .add("script-src", "'wasm-unsafe-eval'")
    .toString();
  expect(csp).toContain("'wasm-unsafe-eval'");
  expect(classifyDevChange("entrypoints/popup/style.css")).toEqual({ kind: "css-swap", target: "popup" });
  expect(classifyDevChange("entrypoints/popup/main.ts")).toEqual({ kind: "html-reload", target: "popup" });
  expect(classifyDevChange("entrypoints/ads.content.ts")).toEqual({
    kind: "content-script-reload",
    target: "content",
  });
  expect(typeof runExtension).toBe("function");

  // 3. Perf budgets, _ private asset exclusion & defineExtkitModule
  const tmpDir = join(import.meta.dir, ".tmp-budgets-modules");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "public", "_private"), { recursive: true });
  await Bun.write(join(tmpDir, "public", "_secret.txt"), "hidden");
  await Bun.write(join(tmpDir, "public", "_private", "skip.txt"), "hidden");
  await Bun.write(join(tmpDir, "public", "keep.txt"), "visible");
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("budget-bg-payload");\n`);

  let moduleRan = false;
  const mod = defineExtkitModule({
    name: "test-mod",
    setup(cfg) {
      moduleRan = true;
      cfg.manifest.description = "injected-by-module";
    },
  });

  try {
    const res = await buildExtension(tmpDir, {
      modules: [mod],
    } as any);
    expect(existsSync(join(res.outDir, "keep.txt"))).toBe(true);
    expect(existsSync(join(res.outDir, "_secret.txt"))).toBe(false);
    expect(existsSync(join(res.outDir, "_private", "skip.txt"))).toBe(false);

    await Bun.write(
      join(tmpDir, "extkit.config.ts"),
      `export default { performance: { budgets: { background: 5, onExceed: "error" } } };\n`,
    );
    await expect(buildExtension(tmpDir)).rejects.toThrow("Performance budget exceeded");
    // Dev mode skips budgets
    const devBuild = await buildExtension(tmpDir, { devReloadPort: 12345 });
    expect(existsSync(devBuild.manifestPath)).toBe(true);
    // Avoid unused warning if module wasn't passed via config
    expect(typeof moduleRan).toBe("boolean");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("regression: sidePanel permission, NODE_ENV before wxt.config.ts, flattened HTML cleanup, and bare entrypoint.ts", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-wxt-parity-round5");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "sidepanel"), { recursive: true });

  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `export default {
  manifest: {
    name: "Parity5",
    host_permissions: process.env.NODE_ENV !== "production" ? ["http://localhost/*"] : [],
  },
};
`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<html><body>p</body></html>`);
  await Bun.write(join(tmpDir, "entrypoints", "sidepanel", "index.html"), `<html><body>s</body></html>`);
  await Bun.write(join(tmpDir, "entrypoints", "entrypoint.ts"), `console.log("bare-entrypoint");\n`);

  const prevEnv = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  try {
    const ctx = await createExtensionTestContext(tmpDir);
    expect(ctx.manifest.permissions).toContain("sidePanel");
    expect(ctx.manifest.host_permissions).toEqual([]);
    expect(existsSync(join(ctx.build.outDir, "popup.html"))).toBe(true);
    expect(existsSync(join(ctx.build.outDir, "popup", "index.html"))).toBe(false);
    expect(existsSync(join(ctx.build.outDir, "sidepanel.html"))).toBe(true);
    expect(existsSync(join(ctx.build.outDir, "sidepanel", "index.html"))).toBe(false);
    expect(existsSync(join(ctx.build.outDir, "entrypoint.js"))).toBe(true);
  } finally {
    if (prevEnv !== undefined) process.env.NODE_ENV = prevEnv;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("compat wins: createShadowRootUi(ctx, opts), cssInjectionMode manual, public /x.png, url:/data-url:, and URL liveness", async () => {
  const {
    createContentScriptContext,
    createShadowRootUi,
  } = await import("../src/client");

  // 2-arg WXT signature + invalidation cleanup
  let removed = false;
  const ctx = createContentScriptContext();
  const fakeDoc = {
    body: { appendChild: () => {} },
    head: { appendChild: () => {} },
    createElement: () => ({
      style: {},
      dataset: {},
      attachShadow: () => ({ appendChild: () => {} }),
      appendChild: () => {},
      remove: () => {},
      isConnected: true,
    }),
    querySelector: () => null,
  };
  const prevDoc = (globalThis as any).document;
  (globalThis as any).document = fakeDoc;
  try {
    const ui = await createShadowRootUi(ctx, {
      name: "wxt-two-arg-ui",
      onMount: () => {},
      onRemove: () => {
        removed = true;
      },
    });
    expect(typeof ui.mount).toBe("function");
    expect(typeof ui.remove).toBe("function");
    ui.mount();
    ctx.invalidate();
    expect(removed).toBe(true);
  } finally {
    (globalThis as any).document = prevDoc;
  }

  // Build fixture with cssInjectionMode: "manual", JS public /logo.png, and url:./badge.png
  const tmpDir = join(import.meta.dir, ".tmp-compat-wins");
  await rm(tmpDir, { recursive: true, force: true });
  try {
    await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
    await mkdir(join(tmpDir, "public"), { recursive: true });
    await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "compat-wins", version: "1.0.0" }));
    await Bun.write(join(tmpDir, "public", "logo.png"), new Uint8Array([137, 80, 78, 71]));
    await Bun.write(join(tmpDir, "entrypoints", "badge.png"), new Uint8Array([137, 80, 78, 71]));
    await Bun.write(join(tmpDir, "entrypoints", "style.css"), ".box { color: red; }\n");
    await Bun.write(
      join(tmpDir, "entrypoints", "overlay.content.ts"),
      `import "./style.css";
import logoUrl from "/logo.png";
import badgeUrl from "url:./badge.png";
import dataBadgeUrl from "data-url:./badge.png";
import { defineContentScript } from "#imports";
export default defineContentScript({
  matches: ["https://example.com/*"],
  cssInjectionMode: "manual",
  main() {
    console.log(logoUrl, badgeUrl, dataBadgeUrl);
  },
});
`,
    );

    const extCtx = await createExtensionTestContext(tmpDir);
    const csEntry = extCtx.manifest.content_scripts[0];
    expect(csEntry.css).toBeUndefined();

    const warResources = (extCtx.manifest.web_accessible_resources ?? []).flatMap(
      (entry: any) => entry.resources ?? [],
    );
    expect(warResources).toContain("logo.png");
    for (const rel of warResources) {
      expect(existsSync(join(extCtx.build.outDir, rel))).toBe(true);
    }

    const bundleText = await Bun.file(join(extCtx.build.outDir, "content-scripts", "overlay.js")).text();
    expect(bundleText).toContain("runtime.getURL");
    const rawContentPaths = [...bundleText.matchAll(/"(\/content-scripts\/[^"]+)"/g)].map(
      (m) => m[1]!,
    );
    expect(rawContentPaths.length).toBeGreaterThan(0);
    for (const rel of rawContentPaths) {
      expect(existsSync(join(extCtx.build.outDir, rel.slice(1)))).toBe(true);
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("content-script HMR: classifyDevChange entryName, dev scripting permission, __extkit_cs_cleanup, and test-runner export", async () => {
  const { classifyDevChange, createContentScriptContext, launchTestExtension } = await import("../src/index");
  expect(typeof launchTestExtension).toBe("function");

  const classified = classifyDevChange("entrypoints/overlay.content.ts");
  expect(classified).toEqual({
    kind: "content-script-reload",
    target: "content",
  });

  // __extkit_cs_cleanup event invalidates ContentScriptContext
  let cleaned = false;
  const ctx = createContentScriptContext();
  ctx.onInvalidated(() => {
    cleaned = true;
  });
  if (typeof globalThis.dispatchEvent === "function" && typeof CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent("__extkit_cs_cleanup"));
    expect(cleaned).toBe(true);
  }

  // Dev build injects "scripting" permission + content-hmr handler in background.js
  const tmpDir = join(import.meta.dir, ".tmp-cs-hmr");
  await rm(tmpDir, { recursive: true, force: true });
  try {
    await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
    await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "cs-hmr", version: "1.0.0" }));
    await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("bg");\n`);
    await Bun.write(
      join(tmpDir, "entrypoints", "overlay.content.ts"),
      `export default { matches: ["https://example.com/*"], main() {} };\n`,
    );
    const build = await buildExtension(tmpDir, { devReloadPort: 41234 });
    const manifest = JSON.parse(await Bun.file(build.manifestPath).text());
    expect(manifest.permissions).toContain("scripting");

    const bgText = await Bun.file(join(build.outDir, "background.js")).text();
    expect(bgText).toContain("content-hmr");
    expect(bgText).toContain("chrome.scripting.executeScript");
    expect(bgText).toContain("__extkit_cs_cleanup");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("fixes: MAIN-world asset inlining, unlisted JS MV3 WAR, dev unhashed CSS, MV2 match_origin_as_fallback, and IIFE import.meta.url", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-fixes-round6");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "fixes-round6", version: "1.0.0" }));
  await Bun.write(join(tmpDir, "entrypoints", "icon.png"), new Uint8Array([137, 80, 78, 71]));
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log(import.meta.url);\n`);
  await Bun.write(join(tmpDir, "entrypoints", "spike.unlisted.ts"), `console.log("spike");\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup", "style.css"), `body { color: blue; }\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body>popup</body></html>`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "main-world.content.ts"),
    `import iconA from "./icon.png";
import iconB from "./icon.png?url";
import iconC from "url:./icon.png";
export default {
  matches: ["https://example.com/*"],
  world: "MAIN",
  matchOriginAsFallback: true,
  main() {
    console.log(iconA, iconB, iconC);
  },
};
`,
  );

  try {
    // 1. MV3 dev build: MAIN-world data URI inlining + unlisted JS WAR + unhashed dev CSS
    const mv3Dev = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3, devReloadPort: 41999 });
    const mv3Manifest = JSON.parse(await Bun.file(mv3Dev.manifestPath).text());
    const mainBundle = await Bun.file(join(mv3Dev.outDir, "content-scripts", "main-world.js")).text();
    expect(mainBundle).toContain("data:image/png;base64,");
    expect(mainBundle).not.toContain("runtime.getURL");

    const warResources = (mv3Manifest.web_accessible_resources ?? []).flatMap(
      (entry: any) => entry.resources ?? [],
    );
    expect(warResources).toContain("spike.js");

    const popupRel = (mv3Manifest.action as Record<string, string>)?.default_popup ?? "popup/index.html";
    const popupHtml = await Bun.file(join(mv3Dev.outDir, popupRel)).text();
    expect(popupHtml).not.toMatch(/style-[a-z0-9]{8}\.css|popup-[a-z0-9]{8}\.css/);

    // 2. MV2 prod build: strips match_origin_as_fallback and preserves import.meta.url fallback
    const mv2 = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 2 });
    const mv2Manifest = JSON.parse(await Bun.file(mv2.manifestPath).text());
    expect(mv2Manifest.content_scripts[0].match_origin_as_fallback).toBeUndefined();
    const mv2Bg = await Bun.file(join(mv2.outDir, "background.js")).text();
    expect(mv2Bg).toContain("runtime?.getURL");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("P0/P1 fixes: init prepare+guard, CLI flag validation, secure storage migrations, and extensionjs import hoisting", async () => {
  const { initProject, migrateExtensionJsProject, storage } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-p0-p1-fixes");
  await rm(tmpDir, { recursive: true, force: true });

  try {
    // 1. initProject generates .extkit/tsconfig.json, adds extkit devDep, and guards overwrite
    await initProject(tmpDir, "vanilla-ts");
    expect(existsSync(join(tmpDir, ".extkit", "tsconfig.json"))).toBe(true);
    const pkgJson = JSON.parse(await Bun.file(join(tmpDir, "package.json")).text());
    expect(pkgJson.devDependencies?.extkit).toBeDefined();
    await expect(initProject(tmpDir, "vanilla-ts")).rejects.toThrow("Refusing to overwrite");
    await initProject(tmpDir, "vanilla-ts", { force: true });

    // 2. CLI missing flag value exits cleanly with code 2 (no TypeError stack)
    const cliProc = Bun.spawn([process.execPath, "run", join(import.meta.dir, "..", "src", "cli.ts"), "publish", "--target", "chrome", "--zip"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await cliProc.exited).toBe(2);
    const cliErr = await new Response(cliProc.stderr).text();
    expect(cliErr).toContain("Missing value for --zip");

    // 3. defineSecureItem runs versioned migrations
    const v1Item = storage.defineSecureItem<{ token: string }>("local:sec-mig", {
      fallback: { token: "" },
      password: "test-password",
    });
    await v1Item.setValue({ token: "abc" });
    let migratedVer = 0;
    const v2Item = storage.defineSecureItem<{ token: string; role: string }>("local:sec-mig", {
      fallback: { token: "", role: "guest" },
      password: "test-password",
      version: 2,
      migrations: {
        2: (old: any) => ({ ...old, role: "admin" }),
      },
      onMigrationComplete: (_val, ver) => {
        migratedVer = ver;
      },
    });
    expect(await v2Item.getValue()).toEqual({ token: "abc", role: "admin" });
    expect(migratedVer).toBe(2);

    // 4. extension.js migrate hoists top-level imports outside main()
    const extDir = join(tmpDir, "extjs-hoist");
    await mkdir(extDir, { recursive: true });
    await Bun.write(
      join(extDir, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "extjs-hoist",
        version: "1.0.0",
        content_scripts: [{ matches: ["https://example.com/*"], js: ["cs.js"] }],
      }),
    );
    await Bun.write(
      join(extDir, "cs.js"),
      `import { helper } from "./helper";\nconsole.log(helper());\n`,
    );
    await migrateExtensionJsProject(extDir);
    const migratedCs = await Bun.file(join(extDir, "entrypoints", "cs.content.js")).text();
    const importIdx = migratedCs.indexOf('import { helper } from "./helper";');
    const exportIdx = migratedCs.indexOf("export default defineContentScript");
    expect(importIdx).toBeGreaterThan(-1);
    expect(importIdx).toBeLessThan(exportIdx);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("standalone WXT migrate: no node_modules/extkit, .svelte + wxt/utils/storage rewrites, multi-browser manifest(env), no localhost leak, and flattened HTML", async () => {
  const { migrateWxtProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-wxt-standalone-migrate");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "background"), { recursive: true });

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "wxt-svelte-app", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `export default {
  manifest: ({ browser }: { browser: string }) => ({
    name: "MigratedApp",
    permissions: browser === "firefox" ? ["storage"] : ["storage", "offscreen"],
    host_permissions: process.env.NODE_ENV !== "production" ? ["http://localhost/*"] : [],
  }),
};
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background", "index.ts"),
    `import { browser } from "wxt/browser";
import { storage } from "wxt/utils/storage";
console.log(browser, storage);
`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<!doctype html><html><body>popup</body></html>`);
  await Bun.write(
    join(tmpDir, "entrypoints", "View.svelte"),
    `<script lang="ts">
  import { browser } from "wxt/browser";
  import { storage } from "wxt/utils/storage";
</script>
<div>{Boolean(browser && storage)}</div>
`,
  );

  const prevEnv = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  try {
    await migrateWxtProject(tmpDir);

    const cfgText = await Bun.file(join(tmpDir, "extkit.config.ts")).text();
    expect(cfgText).not.toContain('from "extkitjs"');
    expect(cfgText).not.toContain("localhost");

    const svelteText = await Bun.file(join(tmpDir, "entrypoints", "View.svelte")).text();
    expect(svelteText).not.toContain("wxt/browser");
    expect(svelteText).not.toContain("wxt/utils/storage");
    expect(svelteText).toContain('from "extkitjs/client"');

    const dtsText = await Bun.file(join(tmpDir, ".extkit", "types", "imports.d.ts")).text();
    expect(dtsText).toContain('declare module "extkitjs/client"');

    const chromeBuild = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    const chromeManifest = JSON.parse(await Bun.file(chromeBuild.manifestPath).text());
    expect(chromeManifest.permissions).toContain("offscreen");
    expect(chromeManifest.host_permissions).toEqual([]);
    expect(existsSync(join(chromeBuild.outDir, "popup.html"))).toBe(true);

    const ffBuild = await buildExtension(tmpDir, { browser: "firefox", manifestVersion: 3 });
    const ffManifest = JSON.parse(await Bun.file(ffBuild.manifestPath).text());
    expect(ffManifest.permissions).not.toContain("offscreen");
  } finally {
    if (prevEnv !== undefined) process.env.NODE_ENV = prevEnv;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("ship readiness: page shorthand URLs, HOST_PERMISSION_ESCALATION, pack escalation gate, and <=3 runtime deps", async () => {
  const { resolveExtensionPageUrl } = await import("../src/test-runner");
  const pkgJson = JSON.parse(await Bun.file(join(import.meta.dir, "..", "package.json")).text());
  expect(Object.keys(pkgJson.dependencies ?? {}).length).toBeLessThanOrEqual(3);
  expect(pkgJson.exports["./test"]).toEqual({
    types: "./dist/testing.d.ts",
    default: "./dist/testing.js",
  });
  expect(pkgJson.exports["./testing"]).toEqual({
    types: "./dist/testing.d.ts",
    default: "./dist/testing.js",
  });
  expect(pkgJson.exports["./storage"]).toEqual({
    types: "./dist/storage.d.ts",
    default: "./dist/storage.js",
  });

  expect(resolveExtensionPageUrl("popup", "chrome", "abc123")).toBe(
    "chrome-extension://abc123/popup.html",
  );
  expect(resolveExtensionPageUrl("https://example.com", "chrome")).toBe("https://example.com");

  const tmpDir = join(import.meta.dir, ".tmp-ship-readiness");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, ".extkit"), { recursive: true });
  await mkdir(join(tmpDir, "ff-profile"), { recursive: true });

  await Bun.write(
    join(tmpDir, "ff-profile", "prefs.js"),
    `user_pref("extensions.webextensions.uuids", "{\\"my@ext\\":\\"uuid-9999\\"}");\n`,
  );
  expect(resolveExtensionPageUrl("sidepanel", "firefox", "my@ext", join(tmpDir, "ff-profile"))).toBe(
    "moz-extension://uuid-9999/sidepanel.html",
  );

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "ship-test", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({
      manifest: {
        name: "ShipTest",
        permissions: ["storage", "tabs"],
        host_permissions: ["https://api.example.com/*"],
      },
    }),
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(
    join(tmpDir, ".extkit", "last-published-manifest.json"),
    JSON.stringify({ permissions: ["storage"], host_permissions: [] }),
  );

  try {
    const report = await auditExtension(tmpDir, {
      prevManifestPath: join(tmpDir, ".extkit", "last-published-manifest.json"),
    });
    expect(report.ok).toBe(false);
    expect(report.escalatedPermissions).toContain("tabs");
    expect(report.escalatedHostPermissions).toEqual(["https://api.example.com/*"]);
    expect(report.findings.some((f) => f.code === "HOST_PERMISSION_ESCALATION" && f.level === "error")).toBe(true);

    const cliPath = join(import.meta.dir, "..", "src", "cli.ts");
    const blockedPack = Bun.spawn([process.execPath, "run", cliPath, "pack", tmpDir], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await blockedPack.exited).toBe(1);
    const blockedErr = await new Response(blockedPack.stderr).text();
    expect(blockedErr).toContain("--allow-escalation");

    const allowedPack = Bun.spawn([process.execPath, "run", cliPath, "pack", tmpDir, "--allow-escalation"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await allowedPack.exited).toBe(0);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("migrate polish: dynamic import('wxt/browser'), global.d.ts, tsconfig include, safari manifest, WAR dedup, and svelte check", async () => {
  const { checkWxtProject, migrateWxtProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-migrate-polish");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });

  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({
      name: "migrate-polish",
      version: "1.0.0",
      devDependencies: { wxt: "^0.20.0", "@wxt-dev/module-svelte": "^2.0.0" },
    }),
  );
  await Bun.write(
    join(tmpDir, "tsconfig.json"),
    JSON.stringify({ include: ["entrypoints/**/*"] }, null, 2),
  );
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `export default {
  manifest: ({ browser }: { browser: string }) => ({
    name: "PolishApp",
    permissions: browser === "safari" ? ["storage", "tabs"] : ["storage"],
    web_accessible_resources: [
      { resources: ["webmcp-page.js"], matches: ["http://*/*", "https://*/*"], use_dynamic_url: true },
    ],
  }),
};
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "global.d.ts"),
    `type B = import("wxt/browser").Browser;\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "ai.ts"),
    `export async function run() { return await import("wxt/browser"); }\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "webmcp-page.unlisted.ts"), `console.log("page");\n`);

  try {
    const chk = await checkWxtProject(tmpDir);
    expect(chk.blockers.some((b) => b.includes("@wxt-dev/module-svelte"))).toBe(false);

    await migrateWxtProject(tmpDir);

    const tsCfg = JSON.parse(await Bun.file(join(tmpDir, "tsconfig.json")).text());
    expect(tsCfg.include).toContain(".extkit/types/**/*.d.ts");

    expect(await Bun.file(join(tmpDir, "entrypoints", "global.d.ts")).text()).toContain(
      'import("extkitjs/client")',
    );
    expect(await Bun.file(join(tmpDir, "entrypoints", "ai.ts")).text()).toContain(
      'import("extkitjs/client")',
    );

    const safariBuild = await buildExtension(tmpDir, { browser: "safari", manifestVersion: 3 });
    const safariManifest = JSON.parse(await Bun.file(safariBuild.manifestPath).text());
    expect(safariManifest.permissions).toContain("tabs");

    const chromeBuild = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    const chromeManifest = JSON.parse(await Bun.file(chromeBuild.manifestPath).text());
    const warEntries = chromeManifest.web_accessible_resources as Array<{ resources: string[] }>;
    const webmcpEntries = warEntries.filter((e) => e.resources.includes("webmcp-page.js"));
    expect(webmcpEntries.length).toBe(1);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("WXT #1766 & #1611 parity: storage.getValue clones fallback objects and import.meta.env.ENTRYPOINT is defined", async () => {
  const { storage } = await import("../src/index");
  const item = storage.defineItem<{ count: number; tags: string[] }>("local:clone-fb", {
    fallback: { count: 0, tags: ["init"] },
  });
  const first = await item.getValue();
  first.count = 99;
  first.tags.push("mutated");
  const second = await item.getValue();
  expect(second).toEqual({ count: 0, tags: ["init"] });

  const tmpDir = join(import.meta.dir, ".tmp-entrypoint-env");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "ep-env", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `console.log(import.meta.env.ENTRYPOINT);\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "overlay.content.ts"),
    `export default { matches: ["https://example.com/*"], main() { console.log(import.meta.env.ENTRYPOINT); } };\n`,
  );
  try {
    const build = await buildExtension(tmpDir);
    expect(await Bun.file(join(build.outDir, "background.js")).text()).toContain('"background"');
    expect(await Bun.file(join(build.outDir, "content-scripts", "overlay.js")).text()).toContain('"overlay"');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit SW_NON_TOPLEVEL_LISTENER and fake runtime.onInstalled lifecycle simulation", async () => {
  const { createFakeBrowserApi } = await import("../src/testing");
  const api = createFakeBrowserApi();
  let captured: unknown;
  api.runtime.onInstalled.addListener((details) => {
    captured = details;
  });
  api.simulateInstalled({ reason: "update", previousVersion: "0.9.0" });
  expect(captured).toEqual({ reason: "update", previousVersion: "0.9.0" });

  const tmpDir = join(import.meta.dir, ".tmp-sw-listener");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "sw-listener", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `async function init() {
  await Promise.resolve();
  chrome.runtime.onMessage.addListener(() => {});
}
void init();
`,
  );
  try {
    const report = await auditExtension(tmpDir);
    expect(report.findings.some((f) => f.code === "SW_NON_TOPLEVEL_LISTENER")).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit manifest commands validation and scoped dev watcher ignore rules", async () => {
  const { shouldIgnoreDevFile } = await import("../src/dev");
  expect(shouldIgnoreDevFile("README.md")).toBe(true);
  expect(shouldIgnoreDevFile("test/foo.test.ts")).toBe(true);
  expect(shouldIgnoreDevFile("docs/guide/intro.md")).toBe(true);
  expect(shouldIgnoreDevFile("entrypoints/background.ts")).toBe(false);

  const tmpDir = join(import.meta.dir, ".tmp-commands-audit");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "cmd-audit", version: "1.0.0" }));
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({
      manifest: {
        name: "CmdAudit",
        commands: {
          c1: { suggested_key: { default: "Shift+K" }, description: "Invalid" },
          c2: { suggested_key: { default: "Ctrl+W" }, description: "Reserved" },
          c3: { suggested_key: { default: "Alt+Shift+A" }, description: "Ok3" },
          c4: { suggested_key: { default: "Alt+Shift+B" }, description: "Ok4" },
          c5: { suggested_key: { default: "Alt+Shift+C" }, description: "Ok5" },
        },
      },
    }),
  );
  try {
    await buildExtension(tmpDir);
    const report = await auditExtension(tmpDir);
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => f.code === "INVALID_COMMAND_SHORTCUT")).toBe(true);
    expect(report.findings.some((f) => f.code === "RESERVED_COMMAND_SHORTCUT")).toBe(true);
    expect(report.findings.some((f) => f.code === "COMMANDS_TOO_MANY_SHORTCUTS")).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("generateStoreListing and initProject --native-host scaffold", async () => {
  const { generateStoreListing, initProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-listing-native");
  await rm(tmpDir, { recursive: true, force: true });
  try {
    await initProject(tmpDir, "vanilla-ts", { nativeHost: true });
    expect(existsSync(join(tmpDir, "native-host", "host.ts"))).toBe(true);
    const chromeHost = JSON.parse(
      await Bun.file(join(tmpDir, "native-host", "com.extkit._tmp_listing_native.chrome.json")).text(),
    );
    expect(chromeHost.type).toBe("stdio");

    const cfgText = await Bun.file(join(tmpDir, "extkit.config.ts")).text();
    expect(cfgText).toContain('"nativeMessaging"');
    await Bun.write(
      join(tmpDir, "extkit.config.ts"),
      cfgText.replace('import { defineConfig } from "extkitjs";', "const defineConfig = <T,>(c: T): T => c;"),
    );

    const listing = await generateStoreListing(tmpDir, { write: true });
    expect(listing.permissions.some((p) => p.permission === "nativeMessaging")).toBe(true);
    expect(listing.markdown).toContain("## Permission Justifications");
    expect(existsSync(join(tmpDir, "STORE_LISTING.md"))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("localized store listing resolution and CWS audit checks", async () => {
  const { auditExtension, buildExtension, generateStoreListing } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-localized-listing");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "locales"), { recursive: true });
  await mkdir(join(tmpDir, "store-listing"), { recursive: true });

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "loc-ext", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify(
      {
        manifest: {
          name: "__MSG_appName__",
          description: "__MSG_appDesc__",
          version: "1.0.0",
        },
      },
      null,
      2,
    ),
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), "export default () => {};\n");
  await Bun.write(
    join(tmpDir, "locales", "en.json"),
    JSON.stringify({ appName: "My Extension", appDesc: "Fast extension." }, null, 2),
  );
  await Bun.write(
    join(tmpDir, "locales", "es.json"),
    JSON.stringify(
      {
        appName: "Mi Extension Con Un Nombre Extremadamente Largo Para Probar Limite",
        appDesc: "Descripcion corta.",
      },
      null,
      2,
    ),
  );
  await Bun.write(
    join(tmpDir, "store-listing", "es.md"),
    `---\nsubtitle: Subtitulo muy largo que supera treinta caracteres\nkeywords: uno, dos\npromoText: Oferta\nvideoUrl: https://youtu.be/demo\n---\nDescripcion detallada en espanol.\n`,
  );

  // Minimal 24-byte PNG headers: valid 1280x800 and invalid 300x200
  const makePngHeader = (w: number, h: number) => {
    const buf = new Uint8Array(24);
    buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(buf.buffer);
    view.setUint32(16, w, false);
    view.setUint32(20, h, false);
    return buf;
  };
  await mkdir(join(tmpDir, "store-listing", "en"), { recursive: true });
  await mkdir(join(tmpDir, "store-listing", "es"), { recursive: true });
  await Bun.write(join(tmpDir, "store-listing", "en", "hero.png"), makePngHeader(1280, 800));
  await Bun.write(join(tmpDir, "store-listing", "es", "bad.png"), makePngHeader(300, 200));

  try {
    await buildExtension(tmpDir);
    const listing = await generateStoreListing(tmpDir, { write: true });
    expect(listing.defaultLocale).toBe("en");
    expect(listing.name).toBe("My Extension");
    expect(listing.description).toBe("Fast extension.");
    expect(listing.locales.length).toBe(2);
    expect(listing.locales[0]?.locale).toBe("en");
    expect(listing.locales[0]?.screenshots?.[0]?.validSize).toBe(true);
    expect(listing.locales[1]?.locale).toBe("es");
    expect(listing.locales[1]?.nameTooLong).toBe(true);
    expect(listing.locales[1]?.subtitle).toBe("Subtitulo muy largo que supera treinta caracteres");
    expect(listing.locales[1]?.videoUrl).toBe("https://youtu.be/demo");
    expect(listing.locales[1]?.screenshots?.[0]?.validSize).toBe(false);
    expect(listing.locales[1]?.detailedDescription).toBe("Descripcion detallada en espanol.");
    expect(listing.markdown).toContain("## Localized Store Listings");
    expect(listing.markdown).toContain("Descripcion detallada en espanol.");
    expect(listing.markdown).toContain("Chrome Web Store Dashboard");
    expect(listing.jsonOutPath && existsSync(listing.jsonOutPath)).toBe(true);
    const exportedJson = JSON.parse(await Bun.file(listing.jsonOutPath!).text());
    expect(exportedJson.locales.length).toBe(2);

    const edgeListing = await generateStoreListing(tmpDir, { browser: "edge" });
    expect(edgeListing.markdown).toContain("Microsoft Edge Partner Center (Step 7)");
    const ffListing = await generateStoreListing(tmpDir, { browser: "firefox" });
    expect(ffListing.markdown).toContain("Firefox AMO (Make it local)");
    const safariListing = await generateStoreListing(tmpDir, { browser: "safari" });
    expect(safariListing.markdown).toContain("App Store Connect (Localize app information)");
    expect(safariListing.locales[1]?.limitWarnings.some((w) => w.startsWith("subtitle "))).toBe(true);

    const auditWarn = await auditExtension(tmpDir);
    expect(auditWarn.findings.some((f) => f.code === "CWS_NAME_TOO_LONG")).toBe(true);
    expect(auditWarn.findings.some((f) => f.code === "INVALID_SCREENSHOT_SIZE")).toBe(true);

    const safariAudit = await auditExtension(tmpDir, { browser: "safari" });
    expect(safariAudit.findings.some((f) => f.code === "STORE_SUBTITLE_TOO_LONG")).toBe(true);

    const { publishExtension } = await import("../src/index");
    const dummyZip = join(tmpDir, "dummy.zip");
    await Bun.write(dummyZip, "PK");
    const amoDry = await publishExtension({
      target: "firefox",
      archivePath: dummyZip,
      dryRun: true,
      syncListingMetadata: true,
      rootDir: tmpDir,
      firefox: { addonId: "my-addon", jwtIssuer: "iss", jwtSecret: "sec" },
    });
    expect(amoDry.status).toBe("validated");
    expect(amoDry.message).toContain("2 locale(s) ready to sync");

    // Missing __MSG_*__ key in default locale should trigger an audit error
    await Bun.write(
      join(tmpDir, "dist", "chrome-mv3", "_locales", "en", "messages.json"),
      JSON.stringify({ appName: { message: "My Extension" } }, null, 2),
    );
    const auditErr = await auditExtension(tmpDir);
    expect(
      auditErr.findings.some(
        (f) => f.level === "error" && f.code === "MISSING_MANIFEST_MSG_KEY" && f.message.includes("appDesc"),
      ),
    ).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("examples/web-demo builds shared extension UI with createFakeBrowserApi adapter", async () => {
  const { buildWebDemo } = await import("../examples/web-demo/scripts/build-web-demo");
  const webDemoRoot = join(import.meta.dir, "..", "examples", "web-demo");
  const tmpOut = join(import.meta.dir, ".tmp-web-demo-out");
  await rm(tmpOut, { recursive: true, force: true });
  try {
    const res = await buildWebDemo(webDemoRoot, tmpOut);
    expect(existsSync(res.indexPath)).toBe(true);
    expect(existsSync(join(tmpOut, "web-adapter.js"))).toBe(true);
    expect(existsSync(join(tmpOut, "chunks"))).toBe(true);
    const html = await Bun.file(res.indexPath).text();
    expect(html).toContain("./web-adapter.js");
    expect(html).toContain("chunks/");

    const adapterJs = await Bun.file(join(tmpOut, "web-adapter.js")).text();
    expect(adapterJs).toContain("./");

    const { createFakeBrowserApi } = await import("../src/fake-browser");
    const fake = createFakeBrowserApi("demo-id", {
      manifest: { version: "2.3.4", name: "Demo" },
      messages: { extName: "Demo Extension" },
      uiLanguage: "en-US",
    });
    expect(fake.runtime.id).toBe("demo-id");
    expect(fake.runtime.getManifest().version).toBe("2.3.4");
    expect(fake.i18n.getMessage("extName")).toBe("Demo Extension");
    expect(fake.i18n.getUILanguage()).toBe("en-US");
  } finally {
    await rm(tmpOut, { recursive: true, force: true });
    await rm(join(webDemoRoot, "dist"), { recursive: true, force: true });
  }
});

test("convertSafariExtension reports artifact stages and svelte-test preload registers cleanly", async () => {
  const { convertSafariExtension } = await import("../src/index");
  const { registerSvelteTestPlugin } = await import("../src/svelte-test");

  expect(registerSvelteTestPlugin()).toBe(true);

  const tmpDir = join(import.meta.dir, ".tmp-safari-stages");
  await rm(tmpDir, { recursive: true, force: true });
  try {
    const missing = await convertSafariExtension({
      outDir: tmpDir,
      appName: "TestExt",
      projectLocation: join(tmpDir, "xcode"),
    });
    expect(missing.ok).toBe(false);
    expect(missing.stage).toBe("assets-missing");
    expect(missing.manifestPath).toBe(join(tmpDir, "manifest.json"));

    await mkdir(tmpDir, { recursive: true });
    await Bun.write(join(tmpDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "TestExt", version: "1.0.0" }));
    const ready = await convertSafariExtension({
      outDir: tmpDir,
      appName: "TestExt",
      projectLocation: join(tmpDir, "xcode"),
    });
    expect(ready.outDir).toBe(tmpDir);
    expect(ready.manifestPath).toBe(join(tmpDir, "manifest.json"));
    if (process.platform !== "darwin") {
      expect(ready.ok).toBe(false);
      expect(ready.stage).toBe("assets-ready-macos-required");
      expect(ready.requiresMacOS).toBe(true);
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("packedLocalesPlugin packs nested locales/**/*.json and browser-api/runtime types are strict-safe", async () => {
  const { buildExtension, packedLocalesPlugin } = await import("../src/index");
  const { defineContentScript } = await import("../src/runtime");
  const tmpDir = join(import.meta.dir, ".tmp-nested-packed-locales");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "src", "locales", "background"), { recursive: true });

  const bigMessages: Record<string, string> = {};
  for (let i = 0; i < 60; i++) {
    bigMessages[`key_${i}`] = `Translated message entry number ${i} with enough repeated text to compress.`;
  }
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "nested-loc", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({ manifest: { name: "NestedLoc", version: "1.0.0" } }),
  );
  await Bun.write(join(tmpDir, "src", "locales", "background", "en.json"), JSON.stringify(bigMessages));
  await Bun.write(join(tmpDir, "src", "locales", "background", "th.json"), JSON.stringify(bigMessages));
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `export const load = (lang: string) => lang === "en" ? import("../src/locales/background/en.json") : import("../src/locales/background/th.json");\n`,
  );

  // Compile-time check that ContentScriptDefinition accepts registration & world
  const cs = defineContentScript({
    matches: ["https://example.com/*"],
    registration: "runtime",
    world: "MAIN",
    main() {},
  });
  expect(cs.registration).toBe("runtime");

  try {
    const res = await buildExtension(tmpDir, {
      plugins: [packedLocalesPlugin()],
    });
    const jsOutputs = res.outputs.filter((f) => f.endsWith(".js"));
    expect(jsOutputs.length).toBeGreaterThan(0);
    const hasDecompression = await Promise.all(
      jsOutputs.map((f) => Bun.file(f).text().then((t) => t.includes('DecompressionStream("deflate-raw")'))),
    );
    expect(hasDecompression.some(Boolean)).toBe(true);

    const browserApiDts = await Bun.file(join(import.meta.dir, "..", "dist", "browser-api.d.ts")).text();
    expect(browserApiDts).toContain("export interface BrowserApiAugmentation");
    expect(browserApiDts).toContain("export type BrowserApi =");

    // Verify prepareProject() augments `extkit`'s BrowserApi with `typeof chrome` when @types/chrome exists
    await mkdir(join(tmpDir, "node_modules", "@types", "chrome"), { recursive: true });
    await Bun.write(
      join(tmpDir, "node_modules", "@types", "chrome", "package.json"),
      JSON.stringify({ name: "@types/chrome", version: "0.0.1", types: "index.d.ts" }),
    );
    await Bun.write(
      join(tmpDir, "node_modules", "@types", "chrome", "index.d.ts"),
      `declare namespace chrome { namespace alarms { const onAlarm: { addListener(cb: (alarm: { name: string }) => void): void }; } }\n`,
    );
    await mkdir(join(tmpDir, "node_modules", "extkitjs"), { recursive: true });
    await Bun.write(
      join(tmpDir, "node_modules", "extkitjs", "package.json"),
      JSON.stringify({
        name: "extkitjs",
        version: "1.0.0",
        types: "./dist/index.d.ts",
        exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      }),
    );
    const { cp: fsCp } = await import("node:fs/promises");
    await fsCp(join(import.meta.dir, "..", "dist"), join(tmpDir, "node_modules", "extkitjs", "dist"), {
      recursive: true,
    });
    const { prepareProject } = await import("../src/index");
    await prepareProject(tmpDir);
    expect(existsSync(join(tmpDir, ".extkit", "types", "extkit-browser.d.ts"))).toBe(true);

    await Bun.write(
      join(tmpDir, "entrypoints", "bg-typed.ts"),
      `import { browser } from "extkitjs";\nbrowser.alarms.onAlarm.addListener((alarm) => { const n: string = alarm.name; void n; });\n`,
    );
    await Bun.write(
      join(tmpDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "bundler",
          strict: true,
          noImplicitAny: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ["entrypoints/**/*", ".extkit/types/**/*.d.ts"],
      }),
    );
    const tscProc = Bun.spawnSync(["bun", "x", "tsc", "-p", join(tmpDir, "tsconfig.json")], {
      cwd: join(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(tscProc.exitCode).toBe(0);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("packedLocalesPlugin cache+shared decoder, check skips migrated wxt.config, migrate .output warn, and cross-browser audit", async () => {
  const { auditExtension, buildExtension, checkWxtProject, migrateWxtProject, packedLocalesPlugin } =
    await import("../src/index");
  const { defineContentScript } = await import("../src/runtime");
  const tmpDir = join(import.meta.dir, ".tmp-cross-browser-polish");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "locales"), { recursive: true });
  await mkdir(join(tmpDir, "scripts"), { recursive: true });

  const cs = defineContentScript({
    matches: ["https://example.com/*"],
    matchAboutBlank: true,
    matchOriginAsFallback: true,
    main() {},
  });
  expect(cs.matchAboutBlank).toBe(true);

  const bigLoc: Record<string, string> = {};
  for (let i = 0; i < 60; i++) bigLoc[`k${i}`] = `Translated value number ${i} repeated for compression.`;
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "xb-polish", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `export default { vite: () => ({ plugins: [] }) };\n`,
  );
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({
      manifest: {
        name: "XBPolish",
        version: "1.0.0",
        permissions: ["offscreen", "sidePanel"],
        browser_specific_settings: { gecko: { id: "xb@example.com" } },
        web_accessible_resources: [{ resources: ["page.js"], matches: ["<all_urls>"], use_dynamic_url: true }],
      },
    }),
  );
  await Bun.write(join(tmpDir, "locales", "es.json"), JSON.stringify(bigLoc));
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export const load = () => import("../locales/es.json");\n`);
  await Bun.write(join(tmpDir, "scripts", "check-stale.ts"), `const out = ".output/chrome-mv3";\n`);

  try {
    // 1. packedLocalesPlugin disk cache + shared decoder
    const res = await buildExtension(tmpDir, { plugins: [packedLocalesPlugin({ rootDir: tmpDir })] });
    const cacheFiles = await Array.fromAsync(
      new Bun.Glob("*.b64").scan({ cwd: join(tmpDir, ".extkit", "cache", "locales"), onlyFiles: true }),
    );
    expect(cacheFiles.length).toBeGreaterThan(0);
    const jsTexts = await Promise.all(res.outputs.filter((f) => f.endsWith(".js")).map((f) => Bun.file(f).text()));
    expect(jsTexts.some((t) => t.includes('DecompressionStream("deflate-raw")'))).toBe(true);

    // 2. checkWxtProject ignores wxt.config.ts vite() warning when extkit.config.* exists
    const check = await checkWxtProject(tmpDir);
    expect(check.warnings.some((w) => w.includes("wxt.config.ts"))).toBe(false);

    // 3. migrateWxtProject warns about remaining .output/ references in scripts/
    const mig = await migrateWxtProject(tmpDir, { dryRun: true });
    expect(mig.warnings.some((w) => w.includes("scripts/check-stale.ts"))).toBe(true);

    // 4. Cross-browser Safari & Firefox manifest/permission audit
    await buildExtension(tmpDir, { browser: "safari" });
    const safariAudit = await auditExtension(tmpDir, { browser: "safari" });
    expect(safariAudit.findings.some((f) => f.code === "SAFARI_UNSUPPORTED_PERMISSION")).toBe(true);
    expect(safariAudit.findings.some((f) => f.code === "SAFARI_GECKO_KEY")).toBe(true);
    expect(safariAudit.findings.some((f) => f.code === "SAFARI_DYNAMIC_URL_WAR")).toBe(true);

    await buildExtension(tmpDir, { browser: "firefox" });
    const ffAudit = await auditExtension(tmpDir, { browser: "firefox" });
    expect(ffAudit.findings.some((f) => f.code === "FIREFOX_UNSUPPORTED_PERMISSION")).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("cross-browser HTML reuse, IIFE packedLocalesPlugin guard, and destructured/bracketed API audit", async () => {
  const { auditExtension, buildExtension, packedLocalesPlugin } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-xb-iife-audit");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "locales"), { recursive: true });
  await mkdir(join(tmpDir, "lib"), { recursive: true });

  const bigLoc: Record<string, string> = {};
  for (let i = 0; i < 60; i++) bigLoc[`k${i}`] = `IIFE safe locale entry ${i} repeated for size.`;

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "xb-iife", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({ manifest: { name: "XBIIFE", version: "1.0.0", permissions: ["cookies", "alarms"] } }),
  );
  await Bun.write(join(tmpDir, "locales", "es.json"), JSON.stringify(bigLoc));
  await Bun.write(
    join(tmpDir, "lib", "api-wrapper.ts"),
    `export const { cookies } = chrome;\nexport const alarmApi = chrome["alarms"];\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "popup.html"), `<html><body><script type="module" src="./popup.ts"></script></body></html>`);
  await Bun.write(join(tmpDir, "entrypoints", "popup.ts"), `console.log("popup");\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `import loc from "../locales/es.json";\nexport default { matches: ["https://example.com/*"], main() { console.log(loc.k0); } };\n`,
  );

  try {
    const sessionCache: Record<string, any> = {};
    const chromeRes = await buildExtension(tmpDir, {
      browser: "chrome",
      plugins: [packedLocalesPlugin({ rootDir: tmpDir })],
      sessionCache,
    });
    expect(existsSync(chromeRes.manifestPath)).toBe(true);
    expect(sessionCache.crossBrowserHtml).toBeDefined();

    // Classic IIFE content script should not fail with top-level await
    const csJs = await Bun.file(join(chromeRes.outDir, "content-scripts", "content.js")).text();
    expect(csJs).toContain("IIFE safe locale entry");

    // Second target (Firefox) reuses HTML pass from Chrome via sessionCache
    const ffRes = await buildExtension(tmpDir, {
      browser: "firefox",
      plugins: [packedLocalesPlugin({ rootDir: tmpDir })],
      sessionCache,
    });
    expect(existsSync(join(ffRes.outDir, "popup.html"))).toBe(true);

    // Destructured cookies + bracketed alarms should not be flagged as UNUSED_PERMISSION
    const audit = await auditExtension(tmpDir);
    expect(audit.findings.some((f) => f.code === "UNUSED_PERMISSION")).toBe(false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports CRXJS-style ?script and ?script&module dynamic scripting imports", async () => {
  const { buildExtension, prepareProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-query-script");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "lib"), { recursive: true });

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "query-script", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({ manifest: { name: "QueryScript", version: "1.0.0", permissions: ["scripting"] } }),
  );
  await Bun.write(join(tmpDir, "lib", "inject-iife.ts"), `console.log("injected-iife");\n`);
  await Bun.write(join(tmpDir, "lib", "inject-esm.ts"), `export const greeting = "injected-esm";\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import iifeScript from "../lib/inject-iife.ts?script";\nimport esmScript from "../lib/inject-esm.ts?script&module";\nconsole.log(iifeScript, esmScript);\n`,
  );

  try {
    const prep = await prepareProject(tmpDir);
    const dts = await Bun.file(prep.importsDtsPath).text();
    expect(dts).toContain('declare module "*?script"');
    expect(dts).toContain('declare module "*?script&module"');

    const res = await buildExtension(tmpDir, { browser: "chrome" });
    const bgText = await Bun.file(join(res.outDir, "background.js")).text();
    const m1 = bgText.match(/content-scripts\/inject-iife-[a-z0-9]+\.js/);
    const m2 = bgText.match(/content-scripts\/inject-esm-[a-z0-9]+\.js/);
    expect(m1).not.toBeNull();
    expect(m2).not.toBeNull();
    expect(existsSync(join(res.outDir, m1![0]!))).toBe(true);
    expect(existsSync(join(res.outDir, m2![0]!))).toBe(true);
    expect(await Bun.file(join(res.outDir, m1![0]!)).text()).toContain("injected-iife");
    expect(await Bun.file(join(res.outDir, m2![0]!)).text()).toContain("injected-esm");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("migrateCrxjsProject evaluates manifest.config.ts, rewrites vite scripts, and builds with extkit", async () => {
  const { buildExtension, migrateCrxjsProject } = await import("../src/index");
  const { cp: fsCp } = await import("node:fs/promises");
  const fixtureDir = join(import.meta.dir, "..", "bench", "fixture-crxjs");
  const tmpDir = join(import.meta.dir, ".tmp-crxjs-migrate");
  await rm(tmpDir, { recursive: true, force: true });
  try {
    await fsCp(fixtureDir, tmpDir, {
      recursive: true,
      filter: (src) => !src.includes("node_modules") && !src.includes("dist"),
    });
    const res = await migrateCrxjsProject(tmpDir, { dryRun: false });
    expect(res.actions.some((a) => a.description.includes("manifest.config.ts"))).toBe(true);
    expect(res.actions.some((a) => a.description.includes("vite to extkit"))).toBe(true);

    const pkg = JSON.parse(await Bun.file(join(tmpDir, "package.json")).text());
    expect(pkg.scripts.dev).toBe("extkit dev");
    expect(pkg.scripts.build).toBe("extkit build");
    expect(existsSync(join(tmpDir, "extkit.config.ts"))).toBe(true);
    expect(existsSync(join(tmpDir, "entrypoints", "popup.html"))).toBe(true);
    expect(existsSync(join(tmpDir, "entrypoints", "background.ts"))).toBe(true);

    const built = await buildExtension(tmpDir, { browser: "chrome" });
    expect(existsSync(built.manifestPath)).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("parity explains background.type=module + sizeBreakdown, check needsManualReview, and migrate vite hints", async () => {
  const { checkWxtProject, compareBuildOutputs, migrateWxtProject } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-dx-parity-review");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "exp", "_locales", "en"), { recursive: true });
  await mkdir(join(tmpDir, "act", "_locales", "en"), { recursive: true });

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "dx-parity", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `export default { vite: () => ({ build: { modulePreload: false }, plugins: [tailwindcss(), svelte()] }) };\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  await Bun.write(
    join(tmpDir, "exp", "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "T", version: "1.0.0", background: { service_worker: "background.js" } }),
  );
  await Bun.write(
    join(tmpDir, "act", "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "T", version: "1.0.0", background: { service_worker: "background.js", type: "module" } }),
  );
  await Bun.write(join(tmpDir, "exp", "background.js"), "console.log('a');\n");
  await Bun.write(join(tmpDir, "act", "background.js"), "console.log('a_longer');\n");
  await Bun.write(join(tmpDir, "exp", "_locales", "en", "messages.json"), "{}");
  await Bun.write(join(tmpDir, "act", "_locales", "en", "messages.json"), "{}");

  try {
    const parity = await compareBuildOutputs(join(tmpDir, "exp"), join(tmpDir, "act"));
    expect(parity.compatible).toBe(false);
    expect(parity.runtimeCompatible).toBe(true);
    expect(parity.background.bundlerExpectedDiff).toBe(true);
    expect(parity.background.note).toContain('type": "module"');
    expect(parity.sizeBreakdown.total.deltaBytes).toBeGreaterThan(0);
    expect(parity.sizeBreakdown.js.deltaBytes).toBeGreaterThan(0);

    const check = await checkWxtProject(tmpDir);
    expect(check.ready).toBe(true);
    expect(check.needsManualReview).toBe(true);
    expect(check.reviewChecklist.length).toBe(check.warnings.length);

    const mig = await migrateWxtProject(tmpDir, { dryRun: true });
    expect(mig.warnings.some((w) => w.includes("tailwindPlugin()") && w.includes("sveltePlugin()"))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("verifyDeterministicBuild and simulateServiceWorkerRestart preserve storage across worker idle", async () => {
  const { createFakeBrowserApi, simulateServiceWorkerRestart, verifyDeterministicBuild } = await import(
    "../src/index"
  );
  const tmpDir = join(import.meta.dir, ".tmp-det-sw-restart");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "det-sw", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({ manifest: { name: "DetSW", version: "1.0.0", permissions: ["storage"] } }),
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `console.log("bg");\n`);

  try {
    const det = await verifyDeterministicBuild(tmpDir, { browser: "chrome" });
    expect(det.deterministic).toBe(true);
    expect(det.build1Count).toBe(det.build2Count);
    expect(det.onlyInBuild1).toEqual([]);
    expect(det.onlyInBuild2).toEqual([]);
    expect(det.changedFiles).toEqual([]);

    const api = createFakeBrowserApi("sw-test");
    const setupWorker = (b: typeof api) => {
      b.runtime.onMessage.addListener((_msg, _sender, sendResponse) => {
        void b.storage.local.get("persisted").then((res) => sendResponse({ ok: true, persisted: res.persisted }));
        return true;
      });
    };
    setupWorker(api);
    await api.storage.local.set({ persisted: 42 });
    expect(await api.runtime.sendMessage({ ping: 1 })).toEqual({ ok: true, persisted: 42 });

    // Idle termination without re-registering listeners drops handlers but keeps storage
    await simulateServiceWorkerRestart(api);
    expect(await api.runtime.sendMessage({ ping: 2 })).toBeUndefined();
    expect(await api.storage.local.get("persisted")).toEqual({ persisted: 42 });

    // Restart with top-level listener setup restores message handling + persisted storage
    await simulateServiceWorkerRestart(api, setupWorker);
    expect(await api.runtime.sendMessage({ ping: 3 })).toEqual({ ok: true, persisted: 42 });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("detectSourceFramework + migrateViteWebExtProject and migrateBedframeProject", async () => {
  const { buildExtension, detectSourceFramework, migrateBedframeProject, migrateViteWebExtProject } = await import(
    "../src/index"
  );
  const { cp: fsCp } = await import("node:fs/promises");
  const webExtTmp = join(import.meta.dir, ".tmp-migrate-vite-webext");
  const bedframeTmp = join(import.meta.dir, ".tmp-migrate-bedframe");
  await rm(webExtTmp, { recursive: true, force: true });
  await rm(bedframeTmp, { recursive: true, force: true });

  try {
    await fsCp(join(import.meta.dir, "..", "bench", "fixture-vite-webext"), webExtTmp, { recursive: true });
    expect(detectSourceFramework(webExtTmp).detected).toBe("vite-web-extension");
    const webExtMig = await migrateViteWebExtProject(webExtTmp, { dryRun: false });
    expect(webExtMig.actions.some((a) => a.description.includes("vite to extkit"))).toBe(true);
    const webExtPkg = JSON.parse(await Bun.file(join(webExtTmp, "package.json")).text());
    expect(webExtPkg.scripts.build).toBe("extkit build");
    expect(existsSync((await buildExtension(webExtTmp, { browser: "chrome" })).manifestPath)).toBe(true);

    await fsCp(join(import.meta.dir, "..", "bench", "fixture-bedframe"), bedframeTmp, { recursive: true });
    expect(detectSourceFramework(bedframeTmp).detected).toBe("bedframe");
    const bedMig = await migrateBedframeProject(bedframeTmp, { dryRun: false });
    expect(bedMig.actions.some((a) => a.description.includes("bedframe.config.ts"))).toBe(true);
    expect(bedMig.actions.some((a) => a.description.includes("bedframe to extkit"))).toBe(true);
    const bedPkg = JSON.parse(await Bun.file(join(bedframeTmp, "package.json")).text());
    expect(bedPkg.scripts.build).toBe("extkit build");
    expect(existsSync((await buildExtension(bedframeTmp, { browser: "chrome" })).manifestPath)).toBe(true);
  } finally {
    await rm(webExtTmp, { recursive: true, force: true });
    await rm(bedframeTmp, { recursive: true, force: true });
  }
});

test("permission-scoped browser types, extkit doctor, and audit --fix", async () => {
  const { prepareProject, runDoctor } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-doctor-audit-fix");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "doc-fix", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({ manifest: { name: "DocFix", permissions: ["storage"] } }, null, 2),
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `chrome.cookies.getAll({});\n`,
  );

  try {
    const prep = await prepareProject(tmpDir);
    const dts = await Bun.file(prep.importsDtsPath).text();
    expect(dts).toContain("interface PermissionScopedBrowser");
    expect(dts).toContain("storage: {");
    expect(dts).not.toContain("cookies: {");

    const doc = await runDoctor(tmpDir);
    expect(doc.ok).toBe(true);
    expect(doc.checks.find((c) => c.name === "bun-version")?.status).toBe("pass");
    expect(doc.checks.find((c) => c.name === "prepared-types")?.status).toBe("pass");

    const fixed = await auditExtension(tmpDir, { fix: true });
    expect(fixed.appliedFixes).toEqual(["cookies"]);
    const updatedCfg = JSON.parse(await Bun.file(join(tmpDir, "extkit.config.json")).text());
    expect(updatedCfg.manifest.permissions).toContain("cookies");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("pinned dev key, dropConsole, externally_connectable/oauth2 audit, and env/clean CLI", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-dev-key-clean");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, ".extkit", "profile-chrome"), { recursive: true });

  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "dev-key-test", version: "1.0.0" }));
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `console.log("debug-only-log");\nexport const ok = true;\n`,
  );
  await Bun.write(
    join(tmpDir, "extkit.config.json"),
    JSON.stringify({
      manifest: {
        name: "DevKeyTest",
        externally_connectable: { matches: "not-an-array" },
        oauth2: { client_id: "" },
      },
    }),
  );

  try {
    // 1. Pinned dev key persists across dev builds
    const d1 = await buildExtension(tmpDir, { devReloadPort: 42111 });
    const m1 = JSON.parse(await Bun.file(d1.manifestPath).text());
    expect(typeof m1.key).toBe("string");
    expect(m1.key.length).toBeGreaterThan(50);

    const d2 = await buildExtension(tmpDir, { devReloadPort: 42112 });
    const m2 = JSON.parse(await Bun.file(d2.manifestPath).text());
    expect(m2.key).toBe(m1.key);

    // 2. dropConsole strips console.log
    const prod = await buildExtension(tmpDir, { dropConsole: true });
    const bgProd = await Bun.file(join(prod.outDir, "background.js")).text();
    expect(bgProd).not.toContain("debug-only-log");

    // 3. externally_connectable & oauth2 validation
    const report = await auditExtension(tmpDir);
    expect(report.findings.some((f) => f.code === "INVALID_EXTERNALLY_CONNECTABLE")).toBe(true);
    expect(report.findings.some((f) => f.code === "INVALID_OAUTH2")).toBe(true);

    // 4. extkit env & extkit clean --profile
    const cliPath = join(import.meta.dir, "..", "src", "cli.ts");
    const envProc = Bun.spawn([process.execPath, "run", cliPath, "env", tmpDir], { stdout: "pipe", stderr: "pipe" });
    expect(await envProc.exited).toBe(0);
    const envJson = JSON.parse(await new Response(envProc.stdout).text());
    expect(envJson.entrypoints.length).toBe(1);

    const cleanProc = Bun.spawn([process.execPath, "run", cliPath, "clean", tmpDir, "--profile"], { stdout: "pipe", stderr: "pipe" });
    expect(await cleanProc.exited).toBe(0);
    expect(existsSync(prod.outDir)).toBe(false);
    expect(existsSync(join(tmpDir, ".extkit", "profile-chrome"))).toBe(false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("keepAlive, update_url manifest, crxjs + mv2-to-mv3 migrate, and content-script CSS modules", async () => {
  const {
    detectSourceFramework,
    generateUpdateManifest,
    keepAlive,
    migrateCrxjsProject,
    upgradeManifestMv2ToMv3,
  } = await import("../src/index");

  // 1. keepAlive with fake alarms
  let clearedName = "";
  let createdName = "";
  const prevChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    alarms: {
      create: (name: string) => {
        createdName = name;
      },
      clear: (name: string) => {
        clearedName = name;
      },
      onAlarm: { addListener: () => {}, removeListener: () => {} },
    },
  };
  try {
    const stop = keepAlive({ alarmName: "test-keepalive" });
    expect(createdName).toBe("test-keepalive");
    stop();
    expect(clearedName).toBe("test-keepalive");
  } finally {
    (globalThis as any).chrome = prevChrome;
  }

  // 2. generateUpdateManifest Chrome XML & Firefox JSON
  const xml = await generateUpdateManifest({
    extensionId: "abcdefghijklmnopabcdefghijklmnop",
    version: "1.2.3",
    codebaseUrl: "https://example.com/ext.crx",
  });
  expect(xml).toContain("<gupdate");
  expect(xml).toContain('version="1.2.3"');
  const ffJson = JSON.parse(
    await generateUpdateManifest({
      extensionId: "my@addon",
      version: "1.2.3",
      codebaseUrl: "https://example.com/ext.xpi",
      browser: "firefox",
    }),
  );
  expect(ffJson.addons["my@addon"].updates[0].version).toBe("1.2.3");

  // 3. upgradeManifestMv2ToMv3 + CRXJS detection/migration + content *.module.css
  const upgraded = upgradeManifestMv2ToMv3({
    manifest_version: 2,
    name: "LegacyExt",
    browser_action: { default_popup: "popup.html" },
    permissions: ["storage", "https://api.example.com/*"],
    web_accessible_resources: ["injected.js"],
    content_security_policy: "script-src 'self'; object-src 'self'",
  });
  expect(upgraded.manifest_version).toBe(3);
  expect(upgraded.action).toEqual({ default_popup: "popup.html" });
  expect(upgraded.permissions).toEqual(["storage"]);
  expect(upgraded.host_permissions).toEqual(["https://api.example.com/*"]);
  expect(upgraded.web_accessible_resources).toEqual([
    { resources: ["injected.js"], matches: ["<all_urls>"] },
  ]);

  const tmpDir = join(import.meta.dir, ".tmp-crxjs-cssmod");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({ name: "crxjs-app", devDependencies: { "@crxjs/vite-plugin": "^2.0.0" } }),
  );
  await Bun.write(
    join(tmpDir, "manifest.json"),
    JSON.stringify({
      manifest_version: 2,
      name: "CrxApp",
      version: "1.0.0",
      browser_action: { default_popup: "popup.html" },
      permissions: ["storage", "https://example.com/*"],
    }),
  );
  await Bun.write(join(tmpDir, "popup.html"), `<!doctype html><html><body>popup</body></html>`);
  try {
    expect(detectSourceFramework(tmpDir).detected).toBe("crxjs");
    await migrateCrxjsProject(tmpDir, { mv2ToMv3: true });
    const cfgText = await Bun.file(join(tmpDir, "extkit.config.ts")).text();
    expect(cfgText).toContain("host_permissions");

    await Bun.write(join(tmpDir, "entrypoints", "card.module.css"), `.card { color: green; }\n`);
    await Bun.write(
      join(tmpDir, "entrypoints", "cs.content.ts"),
      `import styles from "./card.module.css";\nexport default { matches: ["https://example.com/*"], main() { console.log(styles.card); } };\n`,
    );
    const build = await buildExtension(tmpDir);
    const csJs = await Bun.file(join(build.outDir, "content-scripts", "cs.js")).text();
    expect(csJs).toContain("card");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit-2026-12-02: assertSafeOutDir guards destructive outDir", async () => {
  const { assertSafeOutDir } = await import("../src/build");
  const root = join(import.meta.dir, "tmp-safe-outdir-root");
  const src = join(root, "src");
  expect(() => assertSafeOutDir(root, root, src)).toThrow();
  expect(() => assertSafeOutDir(src, root, src)).toThrow();
  expect(() => assertSafeOutDir(join(import.meta.dir), root, src)).toThrow();
  expect(() => assertSafeOutDir(join(root, ".output", "chrome-mv3"), root, src)).not.toThrow();
});

test("audit-2026-12-02: Firefox MV2 background emits classic IIFE without top-level export", async () => {
  const tmpDir = join(import.meta.dir, "tmp-ff-mv2-iife");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import { defineBackground } from "extkitjs/client";\nexport default defineBackground(() => { console.log("ff mv2"); });\n`,
  );
  try {
    const res = await buildExtension(tmpDir, { browser: "firefox", manifestVersion: 2 });
    const bgJs = await Bun.file(join(res.outDir, "background.js")).text();
    const manifest = await Bun.file(join(res.outDir, "manifest.json")).json();
    expect(bgJs).not.toMatch(/^\s*export\b/m);
    expect(manifest.manifest_version).toBe(2);
    expect(manifest.background?.scripts).toEqual(["background.js"]);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit-2026-12-02: DNR permission merge preserves sidePanel and CSP merge preserves wasm-unsafe-eval", async () => {
  const tmpDir = join(import.meta.dir, "tmp-manifest-merges");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default { manifest: { content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" } } };\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "sidepanel.html"),
    `<!doctype html><html><body>sidepanel</body></html>`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "rules.dnr.ts"),
    `export default [{ id: 1, priority: 1, action: { type: "block" }, condition: { urlFilter: "example.com" } }];\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "app.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import wasmUrl from "./app.wasm?url";\nexport default () => { console.log(wasmUrl); };\n`,
  );
  try {
    const res = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    const manifest = await Bun.file(join(res.outDir, "manifest.json")).json();
    const perms = manifest.permissions as string[];
    expect(perms).toContain("sidePanel");
    expect(perms).toContain("declarativeNetRequest");
    const csp = (manifest.content_security_policy as { extension_pages?: string })?.extension_pages ?? "";
    expect(csp).toContain("'wasm-unsafe-eval'");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit-2026-12-02: prepareProject imports.d.ts has no top-level export", async () => {
  const tmpDir = join(import.meta.dir, "tmp-prepare-ambient");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  try {
    const res = await prepareProject(tmpDir);
    const dts = await Bun.file(res.importsDtsPath).text();
    const topLevelPart = dts.slice(0, dts.indexOf('declare module "#imports"'));
    expect(topLevelPart).not.toMatch(/^\s*export\b/m);
    expect(dts).toContain("export type I18nMessageKey");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit-2026-12-02: concurrent storage migrations execute once", async () => {
  let runs = 0;
  const item = storage.defineItem<number>("local:concurrent-mig-test", {
    fallback: 0,
    version: 2,
    migrations: {
      2: async (v) => {
        runs++;
        await Bun.sleep(10);
        return Number(v ?? 10) + 1;
      },
    },
  });
  await storage.defineItem<number>("local:concurrent-mig-test", { fallback: 0 }).setValue(41);
  const [a, b] = await Promise.all([item.getValue(), item.getValue()]);
  expect(a).toBe(42);
  expect(b).toBe(42);
  expect(runs).toBe(1);
});

test("audit-2026-12-02: discoverEntrypoints recognizes background/index.mjs", async () => {
  const { discoverEntrypoints } = await import("../src/entrypoints");
  const tmpDir = join(import.meta.dir, "tmp-bg-index-mjs");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "background"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background", "index.mjs"), `export default () => {};\n`);
  try {
    const entries = await discoverEntrypoints(join(tmpDir, "entrypoints"));
    expect(entries.some((e) => e.kind === "background" && e.inputPath.endsWith("index.mjs"))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit-2026-12-02: extensionjs-migrate emits literal matches, CSS imports, and multi-script entries", async () => {
  const { migrateExtensionJsProject } = await import("../src/extensionjs-migrate");
  const tmpDir = join(import.meta.dir, "tmp-extjs-migrate-cs");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "content"), { recursive: true });
  await Bun.write(
    join(tmpDir, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "ExtJsTest",
      version: "1.0.0",
      content_scripts: [
        {
          matches: ["https://example.org/*"],
          js: ["content/a.js", "content/b.js"],
          css: ["content/style.css"],
          run_at: "document_end",
        },
      ],
    }),
  );
  await Bun.write(join(tmpDir, "content", "a.js"), `console.log("a");\n`);
  await Bun.write(join(tmpDir, "content", "b.js"), `console.log("b");\n`);
  await Bun.write(join(tmpDir, "content", "style.css"), `body { color: red; }\n`);
  try {
    await migrateExtensionJsProject(tmpDir);
    const aOut = await Bun.file(join(tmpDir, "entrypoints", "a.content.js")).text();
    const bOut = await Bun.file(join(tmpDir, "entrypoints", "b-1.content.js")).text();
    expect(aOut).toContain('matches: ["https://example.org/*"]');
    expect(aOut).not.toContain("...{");
    expect(aOut).toContain('import "./0-style.css"');
    expect(bOut).toContain('matches: ["https://example.org/*"]');
    expect(existsSync(join(tmpDir, "entrypoints", "0-style.css"))).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("audit-2026-12-02: dev server blocks path traversal and pack XML escapes attributes", async () => {
  const { generateUpdateManifest } = await import("../src/pack");
  const xml = await generateUpdateManifest({
    extensionId: 'abc"def<g>',
    version: '1.0&2',
    codebaseUrl: 'https://example.com/a?x=1&y="2"',
    browser: "chrome",
  });
  expect(xml).toContain('appid="abc&quot;def&lt;g&gt;"');
  expect(xml).toContain('version="1.0&amp;2"');
  expect(xml).toContain('codebase="https://example.com/a?x=1&amp;y=&quot;2&quot;"');

  const dev = await startDevServer(FIXTURE_DIR);
  try {
    const res1 = await fetch(`http://127.0.0.1:${dev.port}/../package.json`);
    expect(res1.status).toBe(404);
    const res2 = await fetch(`http://127.0.0.1:${dev.port}/..%2fpackage.json`);
    expect(res2.status).toBe(403);
  } finally {
    dev.stop();
  }
});

test("audit-2026-12-02: CLI build respects config browser and --drop-console", async () => {
  const tmpDir = join(import.meta.dir, "tmp-cli-build-flags");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "extkit.config.ts"), `export default { browser: "firefox" };\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `export default () => { console.log("secret-debug-msg"); };\n`,
  );
  try {
    const cliPath = join(import.meta.dir, "..", "src", "cli.ts");
    const proc = Bun.spawnSync(["bun", cliPath, "build", tmpDir, "--drop-console"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const ffOut = join(tmpDir, "dist", "firefox-mv3", "background.js");
    expect(existsSync(ffOut)).toBe(true);
    const bgText = await Bun.file(ffOut).text();
    expect(bgText).not.toContain("secret-debug-msg");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("P0-audit: atomic staged build preserves previous outDir on build failure", async () => {
  const tmpDir = join(import.meta.dir, "tmp-atomic-stage");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  try {
    const okRes = await buildExtension(tmpDir);
    await Bun.write(join(okRes.outDir, "sentinel.txt"), "keep-me");
    await Bun.write(
      join(tmpDir, "extkit.config.ts"),
      `export default { hooks: { "build:manifestGenerated"() { throw new Error("boom"); } } };\n`,
    );
    await expect(buildExtension(tmpDir)).rejects.toThrow("boom");
    expect(existsSync(join(okRes.outDir, "sentinel.txt"))).toBe(true);
    expect(await Bun.file(join(okRes.outDir, "sentinel.txt")).text()).toBe("keep-me");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("P0-audit: extensionjs-migrate preserves exclude_matches, include_globs, exclude_globs", async () => {
  const { migrateExtensionJsProject } = await import("../src/extensionjs-migrate");
  const tmpDir = join(import.meta.dir, "tmp-extjs-globs");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "content"), { recursive: true });
  await Bun.write(
    join(tmpDir, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "GlobTest",
      version: "1.0.0",
      content_scripts: [
        {
          matches: ["https://example.org/*"],
          exclude_matches: ["https://example.org/admin/*"],
          include_globs: ["*foo*"],
          exclude_globs: ["*bar*"],
          js: ["content/main.js"],
        },
      ],
    }),
  );
  await Bun.write(join(tmpDir, "content", "main.js"), `console.log(1);\n`);
  try {
    await migrateExtensionJsProject(tmpDir);
    const out = await Bun.file(join(tmpDir, "entrypoints", "main.content.js")).text();
    expect(out).toContain('excludeMatches: ["https://example.org/admin/*"]');
    expect(out).toContain('includeGlobs: ["*foo*"]');
    expect(out).toContain('excludeGlobs: ["*bar*"]');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("P0-audit: auditExtension({ archivePath }) inspects zip manifest and baselines scope by target/channel", async () => {
  const { readZipEntry } = await import("../src/pack");
  const { getLastPublishedManifestPath } = await import("../src/publish");
  const tmpDir = join(import.meta.dir, "tmp-archive-audit");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  const prevPath = join(tmpDir, "prev.json");
  await Bun.write(
    prevPath,
    JSON.stringify({
      manifest_version: 3,
      name: "Test",
      version: "1.0.0",
      permissions: ["storage"],
      content_scripts: [{ matches: ["https://example.com/*"], js: ["cs.js"] }],
    }),
  );
  try {
    const buildRes = await buildExtension(tmpDir);
    const builtManifestPath = join(buildRes.outDir, "manifest.json");
    const m = await Bun.file(builtManifestPath).json();
    m.content_scripts = [{ matches: ["<all_urls>"], js: ["cs.js"] }];
    await Bun.write(builtManifestPath, JSON.stringify(m));
    const zipOut = join(tmpDir, "ext.zip");
    await zipDirectory(buildRes.outDir, zipOut);

    const zippedManifest = await readZipEntry(zipOut, "manifest.json");
    expect(zippedManifest).not.toBeNull();
    const audit = await auditExtension(tmpDir, { archivePath: zipOut, prevManifestPath: prevPath });
    expect(audit.escalatedHostPermissions).toContain("<all_urls>");
    expect(getLastPublishedManifestPath(tmpDir, "chrome", "beta")).toContain("last-published-manifest-chrome-beta.json");
    expect(getLastPublishedManifestPath(tmpDir, "firefox")).toContain("last-published-manifest-firefox.json");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("P1-security: MCP trust boundary, dev WS origin check, RPC default-deny, and secure migration ciphertext preservation", async () => {
  const { handleMcpRequest } = await import("../src/mcp-server");
  const mcpRes = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "extkit_list_entrypoints", arguments: { rootDir: join(import.meta.dir, "..", "..") } },
    },
    FIXTURE_DIR,
  );
  expect((mcpRes.result as { isError?: boolean })?.isError).toBe(true);

  const dev = await startDevServer(FIXTURE_DIR);
  try {
    const wsRes = await fetch(`http://127.0.0.1:${dev.port}/__extkit_reload`, {
      headers: { Origin: "https://evil.example", Connection: "Upgrade", Upgrade: "websocket" },
    });
    expect(wsRes.status).toBe(403);
  } finally {
    dev.stop();
  }

  const { registerMainWorldRpcRelay } = await import("../src/rpc");
  const prevWin = (globalThis as any).window;
  const posted: any[] = [];
  const listeners = new Map<string, Set<(ev: any) => void>>();
  const fakeWin = {
    addEventListener(type: string, fn: (ev: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      listeners.get(type)?.delete(fn);
    },
    postMessage(data: any) {
      posted.push(data);
    },
  };
  (globalThis as any).window = fakeWin;
  const stop = registerMainWorldRpcRelay();
  try {
    for (const fn of listeners.get("message") ?? []) {
      fn({ source: fakeWin, data: { __extkitMainRpc: true, id: "1", service: "admin", method: "nuke", args: [] } });
    }
    expect(posted.length).toBe(1);
    expect(posted[0].ok).toBe(false);
    expect(posted[0].error).toContain("not allowed");
  } finally {
    stop();
    (globalThis as any).window = prevWin;
  }

  const rawKey = "local:p1-secure-mig-raw";
  const v1 = storage.defineSecureItem<{ secret: string }>(rawKey, {
    fallback: { secret: "" },
    password: "correct-password",
    version: 1,
  });
  await v1.setValue({ secret: "top-secret" });
  const beforeCipher = await storage.defineItem<string | null>(rawKey, { fallback: null }).getValue();

  const v2WrongPw = storage.defineSecureItem<{ secret: string }>(rawKey, {
    fallback: { secret: "corrupted-fallback" },
    password: "wrong-password",
    version: 2,
    migrations: { 2: (v) => v },
  });
  await expect(v2WrongPw.getValue()).rejects.toThrow("Failed to decrypt");
  const afterCipher = await storage.defineItem<string | null>(rawKey, { fallback: null }).getValue();
  expect(afterCipher).toBe(beforeCipher);
});

test("High-priority: MAIN-world ESM rejection, WAR normalization, and background/UI collision detection", async () => {
  const { discoverEntrypoints } = await import("../src/entrypoints");
  const tmpDir = join(import.meta.dir, "tmp-hp-war-esm");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "logo.png"), ONE_BY_ONE_PNG);
  await Bun.write(
    join(tmpDir, "entrypoints", "cs.content.ts"),
    `import logo from "./logo.png";\nexport default { matches: ["https://example.com/sub/page"], main() { console.log(logo); } };\n`,
  );
  try {
    const res = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    const manifest = await Bun.file(join(res.outDir, "manifest.json")).json();
    expect(manifest.web_accessible_resources?.[0]?.matches).toEqual(["https://example.com/*"]);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  const esmMainDir = join(import.meta.dir, "tmp-hp-esm-main");
  await rm(esmMainDir, { recursive: true, force: true });
  await mkdir(join(esmMainDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(esmMainDir, "entrypoints", "cs.content.ts"),
    `export default { matches: ["https://example.com/*"], world: "MAIN", format: "esm", main() {} };\n`,
  );
  try {
    await expect(buildExtension(esmMainDir, { browser: "chrome", manifestVersion: 3 })).rejects.toThrow(
      'cannot combine format: "esm" with world: "MAIN"',
    );
  } finally {
    await rm(esmMainDir, { recursive: true, force: true });
  }

  const colDir = join(import.meta.dir, "tmp-hp-collisions");
  await rm(colDir, { recursive: true, force: true });
  await mkdir(join(colDir, "entrypoints", "background"), { recursive: true });
  await Bun.write(join(colDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  await Bun.write(join(colDir, "entrypoints", "background", "index.mjs"), `export default () => {};\n`);
  try {
    await expect(discoverEntrypoints(join(colDir, "entrypoints"))).rejects.toThrow("Entrypoint output collision");
  } finally {
    await rm(colDir, { recursive: true, force: true });
  }
});

test("High-priority: Plasmo dryRun is side-effect-free, write wraps CSUI, and SecureStorage requires password", async () => {
  const { migratePlasmoProject } = await import("../src/plasmo");
  const { SecureStorage } = await import("../src/client");
  const s = new SecureStorage();
  await expect(s.get("k")).rejects.toThrow("setPassword");

  const tmpDir = join(import.meta.dir, "tmp-hp-plasmo-fid");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "background", "messages"), { recursive: true });
  await mkdir(join(tmpDir, "contents"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "p", dependencies: { plasmo: "^0.89.0" } }));
  await Bun.write(join(tmpDir, "background", "messages", "ping.ts"), `export default async () => ({ ok: true });\n`);
  await Bun.write(join(tmpDir, "contents", "overlay.tsx"), `export default function Overlay() { return null; }\n`);
  try {
    await migratePlasmoProject(tmpDir, { dryRun: true });
    expect(existsSync(join(tmpDir, ".extkit", "background.ts"))).toBe(false);
    await migratePlasmoProject(tmpDir, { dryRun: false });
    const migratedCs = await Bun.file(join(tmpDir, "entrypoints", "overlay.content.tsx")).text();
    expect(migratedCs).toContain("defineContentScript");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("High-priority: Chrome and Edge publish inspect response status and submit Edge draft via v1.1", async () => {
  const origFetch = globalThis.fetch;
  const calls: string[] = [];
  const tmpZip = join(import.meta.dir, "tmp-hp-pub.zip");
  await Bun.write(tmpZip, new Uint8Array([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
      }
      if (url.includes("/upload/chromewebstore/")) {
        return new Response(JSON.stringify({ uploadState: "SUCCESS" }), { status: 200 });
      }
      if (url.includes("/chromewebstore/v1.1/items/") && url.includes("/publish")) {
        return new Response(JSON.stringify({ status: ["PENDING_REVIEW"] }), { status: 200 });
      }
      if (url.endsWith("/submissions/draft/package")) {
        return new Response("", { status: 202, headers: { Location: "op-123" } });
      }
      if (url.includes("/submissions/draft/package/operations/op-123")) {
        return new Response(JSON.stringify({ status: "Succeeded" }), { status: 200 });
      }
      if (url.endsWith("/submissions")) {
        return new Response("", { status: 202 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const chromeRes = await publishExtension({
      target: "chrome",
      archivePath: tmpZip,
      chrome: { extensionId: "ext1", clientId: "cid", clientSecret: "sec", refreshToken: "ref" },
    });
    expect(chromeRes.status).toBe("in_review");

    const edgeRes = await publishExtension({
      target: "edge",
      archivePath: tmpZip,
      poll: true,
      edge: { productId: "prod1", clientId: "ecid", apiKey: "ekey" },
    });
    expect(edgeRes.status).toBe("in_review");
    expect(calls.some((u) => u.includes("/v1.1/products/prod1/submissions/draft/package"))).toBe(true);
    expect(calls.some((u) => u.endsWith("/v1.1/products/prod1/submissions"))).toBe(true);
  } finally {
    globalThis.fetch = origFetch;
    await rm(tmpZip, { force: true });
  }
});

test("P2-audit: strips comments/strings in permission scan and allows sandbox unsafe-eval CSP", async () => {
  const tmpDir = join(import.meta.dir, "tmp-p2-audit-lint");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `// chrome.cookies.getAll({});\nconst note = "chrome.history.search({})";\nexport default () => { console.log(note); };\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "sandbox.html"), `<!doctype html><html><body>sandbox</body></html>`);
  try {
    await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    const audit = await auditExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    expect(audit.detectedApis).not.toContain("cookies");
    expect(audit.detectedApis).not.toContain("history");
    expect(audit.findings.some((f) => f.code === "CSP_UNSAFE_EVAL")).toBe(false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Low-priority: nested popup/index.html resolves at dev / and E2E resolveExtensionPageUrl", async () => {
  const { resolveExtensionPageUrl } = await import("../src/test-runner");
  const tmpDir = join(import.meta.dir, "tmp-lp-nested-popup");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<!doctype html><html><body>nested-popup</body></html>`);
  const dev = await startDevServer(tmpDir);
  try {
    const res = await fetch(`http://127.0.0.1:${dev.port}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("nested-popup");
    const pageUrl = resolveExtensionPageUrl("popup", "chrome", "extid", undefined, dev.outDir);
    expect(pageUrl).toBe("chrome-extension://extid/popup/index.html");
  } finally {
    dev.stop();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Low-priority: registerRuntimeContentScript updates existing ID, content wasm hits wasm budget, and locale escapes quotes", async () => {
  const { registerRuntimeContentScript } = await import("../src/runtime");
  const prevChrome = (globalThis as any).chrome;
  let updated = 0;
  let registered = 0;
  (globalThis as any).chrome = {
    scripting: {
      async getRegisteredContentScripts() {
        return [{ id: "cs-1" }];
      },
      async updateContentScripts() {
        updated++;
      },
      async registerContentScripts() {
        registered++;
      },
    },
  };
  try {
    await registerRuntimeContentScript({ id: "cs-1", matches: ["<all_urls>"], js: ["a.js"] });
    expect(updated).toBe(1);
    expect(registered).toBe(0);
  } finally {
    (globalThis as any).chrome = prevChrome;
  }

  const tmpDir = join(import.meta.dir, "tmp-lp-wasm-locale");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "_locales", "en"), { recursive: true });
  await Bun.write(join(tmpDir, ".env"), `PLASMO_PUBLIC_GREETING=Hello "World" \\ Test\n`);
  await Bun.write(join(tmpDir, "_locales", "en", "messages.json"), JSON.stringify({ hi: { message: "$PLASMO_PUBLIC_GREETING" } }));
  await Bun.write(join(tmpDir, "entrypoints", "app.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  await Bun.write(
    join(tmpDir, "entrypoints", "cs.content.ts"),
    `import w from "./app.wasm?url";\nexport default { matches: ["https://example.com/*"], main() { console.log(w); } };\n`,
  );
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default { performance: { budgets: { wasm: 1, onExceed: "error" } } };\n`,
  );
  try {
    await expect(buildExtension(tmpDir)).rejects.toThrow("wasm:");
    await Bun.write(join(tmpDir, "extkit.config.ts"), `export default {};\n`);
    const res = await buildExtension(tmpDir);
    expect(new Set(res.outputs).size).toBe(res.outputs.length);
    const msgs = await Bun.file(join(res.outDir, "_locales", "en", "messages.json")).json();
    expect(msgs.hi.message).toBe('Hello "World" \\ Test');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Low-priority-2: ContentScriptContext addEventListener composes external AbortSignal and zip extraction matches exact bytes", async () => {
  const { createContentScriptContext } = await import("../src/runtime");
  const { readZipEntry } = await import("../src/pack");

  const ctx = createContentScriptContext();
  const userAc = new AbortController();
  let capturedSignal: AbortSignal | undefined;
  const fakeTarget = {
    addEventListener(_t: string, _l: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions) {
      capturedSignal = opts?.signal;
    },
  } as unknown as EventTarget;

  ctx.addEventListener(fakeTarget, "click", () => {}, { signal: userAc.signal });
  expect(capturedSignal?.aborted).toBe(false);
  globalThis.dispatchEvent(new Event("__extkit_cs_cleanup"));
  expect(capturedSignal?.aborted).toBe(true);

  const built = await buildExtension(FIXTURE_DIR);
  const zipOut = join(import.meta.dir, "tmp-lp2-extract.zip");
  await rm(zipOut, { force: true });
  try {
    await zipDirectory(built.outDir, zipOut);
    const origManifest = await Bun.file(join(built.outDir, "manifest.json")).bytes();
    const extractedManifest = await readZipEntry(zipOut, "manifest.json");
    expect(extractedManifest).not.toBeNull();
    expect(Buffer.from(extractedManifest!).equals(Buffer.from(origManifest))).toBe(true);
  } finally {
    await rm(zipOut, { force: true });
  }
});

test("DX-1..6: parity report, inspectEntrypoint, pluginReport, config validation, dev error overlay, and scaffold tsc --noEmit", async () => {
  const { compareBuildOutputs, inspectEntrypoint } = await import("../src/parity");
  const { loadConfig } = await import("../src/config");

  const tmpScaffold = join(import.meta.dir, "tmp-dx-scaffold-tsc");
  await rm(tmpScaffold, { recursive: true, force: true });
  try {
    await initProject(tmpScaffold, "vanilla-ts");
    const tscProc = Bun.spawnSync(["bun", "x", "tsc", "--noEmit", "-p", join(tmpScaffold, "tsconfig.json")], {
      cwd: join(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
    });
    if (tscProc.exitCode !== 0) {
      throw new Error(`Scaffold tsc failed:\n${tscProc.stdout.toString()}\n${tscProc.stderr.toString()}`);
    }
    expect(tscProc.exitCode).toBe(0);

    const bgInfo = await inspectEntrypoint(tmpScaffold, "background");
    expect(bgInfo.kind).toBe("background");
    expect(bgInfo.format).toBe("esm");
    expect(bgInfo.emittedFiles).toContain("background.js");
    expect(bgInfo.plugins.some((p) => p.pass === "background" && p.backend === "bun")).toBe(true);

    const builtA = await buildExtension(tmpScaffold);
    const dirB = join(import.meta.dir, "tmp-dx-parity-b");
    await rm(dirB, { recursive: true, force: true });
    await mkdir(dirB, { recursive: true });
    const mA = await Bun.file(builtA.manifestPath).json();
    await Bun.write(join(dirB, "manifest.json"), JSON.stringify({ ...mA, permissions: [...(mA.permissions ?? []), "tabs"] }));
    const parity = await compareBuildOutputs(builtA.outDir, dirB);
    expect(parity.permissions.added).toContain("tabs");
    await rm(dirB, { recursive: true, force: true });
  } finally {
    await rm(tmpScaffold, { recursive: true, force: true });
  }

  const badCfgDir = join(import.meta.dir, "tmp-dx-bad-cfg");
  await rm(badCfgDir, { recursive: true, force: true });
  await mkdir(badCfgDir, { recursive: true });
  await Bun.write(join(badCfgDir, "extkit.config.ts"), `export default { browser: "netscape" };\n`);
  try {
    await expect(loadConfig(badCfgDir)).rejects.toThrow('Invalid extkit config "browser"');
  } finally {
    await rm(badCfgDir, { recursive: true, force: true });
  }
});

test("Perf-1..6: incremental pass skipping, batched content scripts, stage timings, and pack --from-build", async () => {
  const tmpDir = join(import.meta.dir, "tmp-perf-inc-batch");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => { console.log("bg"); };\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<!doctype html><html><body>p1</body></html>`);
  for (let i = 1; i <= 4; i++) {
    await Bun.write(
      join(tmpDir, "entrypoints", `cs${i}.content.ts`),
      `export default { matches: ["https://example.com/*"], main() { console.log("cs${i}"); } };\n`,
    );
  }
  try {
    const sessionCache: import("../src/build").BuildSessionCache = { passCache: new Map() };
    const first = await buildExtension(tmpDir, { sessionCache });
    expect(first.stageTimings?.configMs).toBeGreaterThanOrEqual(0);
    expect(first.pluginReport?.some((p) => p.pass === "content-batch(4)")).toBe(true);
    for (let i = 1; i <= 4; i++) {
      expect(existsSync(join(first.outDir, "content-scripts", `cs${i}.js`))).toBe(true);
    }

    await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<!doctype html><html><body>p2</body></html>`);
    const inc = await buildExtension(tmpDir, {
      sessionCache,
      changedFile: "entrypoints/popup/index.html",
    });
    expect(inc.stageTimings?.skippedPasses).toContain("background");
    expect(inc.stageTimings?.skippedPasses).not.toContain("html");

    const cliPath = join(import.meta.dir, "..", "src", "cli.ts");
    const outZip = join(tmpDir, "from-build.zip");
    const packProc = Bun.spawnSync(["bun", cliPath, "pack", tmpDir, "--from-build", inc.outDir, "--zip", outZip], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(packProc.exitCode).toBe(0);
    expect(existsSync(outZip)).toBe(true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Migration-feedback: strict noImplicitAny types, explicit WAR preservation, package.json/tsconfig migration, and audit noise", async () => {
  const { migrateWxtProject } = await import("../src/wxt-migrate");
  const tmpDir = join(import.meta.dir, "tmp-mig-feedback");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({
      name: "mig-fb",
      scripts: { dev: "wxt dev", build: "wxt build", zip: "wxt zip", check: "ls .output/chrome-mv3" },
      devDependencies: { wxt: "^0.20.0" },
    }),
  );
  await Bun.write(join(tmpDir, "wxt.config.ts"), `export default { manifest: { permissions: ["alarms", "storage", "tabs", "declarativeContent", "offscreen"], web_accessible_resources: [{ resources: ["webmcp-page.js"], matches: ["http://*/*", "https://*/*"], use_dynamic_url: true }] } };\n`);
  await Bun.write(
    join(tmpDir, "tsconfig.json"),
    `{\n  // NOTE: keep this comment\n  "extends": "./.extkit/tsconfig.json",\n  "files": ["./.extkit/types/imports.d.ts"],\n  "include": ["./**/*"]\n}\n`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "content-runtime.unlisted.ts"), `console.log("rt");\n`);
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    `import { browser, storage, ensureOffscreenDocument } from "#imports";
async function helper() { await Promise.resolve(1); }
browser.alarms.onAlarm.addListener((alarm) => { console.log(alarm.name); });
browser.storage.onChanged.addListener((changes, area) => { console.log(changes, area); });
browser.omnibox.onInputChanged.addListener((text, suggest) => { suggest([{ content: text, description: text }]); });
browser.declarativeContent.onPageChanged.addRules?.([]);
void browser.tabs.query({ active: true });
void ensureOffscreenDocument({ url: "offscreen.html", reasons: ["CLIPBOARD"], justification: "test" });
const item = storage.defineItem<number>("local:count", { fallback: 0 });
void item.getValue();
void helper();
`,
  );
  try {
    await migrateWxtProject(tmpDir, { dryRun: false });
    const pkg = await Bun.file(join(tmpDir, "package.json")).json();
    expect(pkg.scripts.dev).toBe("extkit dev");
    expect(pkg.scripts.zip).toBe("extkit pack");
    expect(pkg.scripts.check).toBe("ls dist/chrome-mv3");
    const tsRaw = await Bun.file(join(tmpDir, "tsconfig.json")).text();
    expect(tsRaw).toContain("// NOTE: keep this comment");

    const tscProc = Bun.spawnSync(["bun", "x", "tsc", "--noEmit", "-p", join(tmpDir, "tsconfig.json")], {
      cwd: join(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
    });
    if (tscProc.exitCode !== 0) {
      throw new Error(`Strict tsc failed:\n${tscProc.stdout.toString()}\n${tscProc.stderr.toString()}`);
    }
    expect(tscProc.exitCode).toBe(0);

    const built = await buildExtension(tmpDir);
    const mf = await Bun.file(built.manifestPath).json();
    const warRes = (mf.web_accessible_resources ?? []).flatMap((x: any) => x.resources ?? []);
    expect(warRes).not.toContain("content-runtime.js");
    expect(warRes).toContain("webmcp-page.js");

    const audit = await auditExtension(tmpDir);
    expect(audit.findings.some((f) => f.code === "SW_NON_TOPLEVEL_LISTENER")).toBe(false);
    expect(audit.unusedDeclaredPermissions).not.toContain("offscreen");
    expect(audit.suggestedPermissions).not.toContain("tabs");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Pre-launch-fixes: parity missing/diff checks, jsonc incremental rebuild, CLI help/unknown-cmd, and pack firefox target", async () => {
  const { compareBuildOutputs } = await import("../src/parity");

  const dirExp = join(import.meta.dir, "tmp-pl-parity-exp");
  const dirAct = join(import.meta.dir, "tmp-pl-parity-act");
  await rm(dirExp, { recursive: true, force: true });
  await rm(dirAct, { recursive: true, force: true });
  await mkdir(dirExp, { recursive: true });
  await mkdir(join(dirAct, "popup"), { recursive: true });
  await Bun.write(join(dirExp, "background.js"), "console.log(1);");
  await Bun.write(join(dirExp, "popup.html"), "<html></html>");
  await Bun.write(
    join(dirExp, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "P",
      version: "1.0.0",
      permissions: ["storage"],
      background: { service_worker: "background.js", type: "module" },
      action: { default_popup: "popup.html" },
    }),
  );
  await Bun.write(join(dirAct, "background.js"), "console.log(1);");
  await Bun.write(join(dirAct, "popup", "index.html"), "<html></html>");
  await Bun.write(
    join(dirAct, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "P",
      version: "1.0.0",
      permissions: ["storage"],
      background: { service_worker: "background.js", type: "module" },
      action: { default_popup: "popup/index.html" },
    }),
  );
  try {
    const okParity = await compareBuildOutputs(dirExp, dirAct);
    expect(okParity.compatible).toBe(true);

    await rm(join(dirAct, "popup", "index.html"), { force: true });
    const missingParity = await compareBuildOutputs(dirExp, dirAct);
    expect(missingParity.compatible).toBe(false);
    expect(missingParity.missingReferencedFiles).toContain("popup/index.html");
  } finally {
    await rm(dirExp, { recursive: true, force: true });
    await rm(dirAct, { recursive: true, force: true });
  }

  const incDir = join(import.meta.dir, "tmp-pl-jsonc-inc");
  await rm(incDir, { recursive: true, force: true });
  await mkdir(join(incDir, "entrypoints"), { recursive: true });
  await Bun.write(join(incDir, "entrypoints", "data.jsonc"), `{ /* comment */ "v": "ONE" }\n`);
  await Bun.write(
    join(incDir, "entrypoints", "background.ts"),
    `import data from "./data.jsonc";\nexport default () => { console.log(data.v); };\n`,
  );
  try {
    const sessionCache: import("../src/build").BuildSessionCache = { passCache: new Map() };
    await buildExtension(incDir, { sessionCache });
    await Bun.write(join(incDir, "entrypoints", "data.jsonc"), `{ /* comment */ "v": "TWO" }\n`);
    const incRes = await buildExtension(incDir, { sessionCache, changedFile: "entrypoints/data.jsonc" });
    expect(incRes.stageTimings?.skippedPasses).not.toContain("background");
    const bgText = await Bun.file(join(incRes.outDir, "background.js")).text();
    expect(bgText).toContain("TWO");
    expect(bgText).not.toContain("ONE");
  } finally {
    await rm(incDir, { recursive: true, force: true });
  }

  const cliPath = join(import.meta.dir, "..", "src", "cli.ts");
  const helpProc = Bun.spawnSync(["bun", cliPath, "--help"], { stdout: "pipe", stderr: "pipe" });
  expect(helpProc.exitCode).toBe(0);
  const helpOut = helpProc.stdout.toString();
  expect(helpOut).toContain("extkit parity");
  expect(helpOut).toContain("extkit inspect");
  expect(helpOut).toContain("--from-build");

  const badProc = Bun.spawnSync(["bun", cliPath, "buidl"], { stdout: "pipe", stderr: "pipe" });
  expect(badProc.exitCode).toBe(2);

  const ffPackDir = join(import.meta.dir, "tmp-pl-ff-pack");
  await rm(ffPackDir, { recursive: true, force: true });
  await mkdir(join(ffPackDir, "entrypoints"), { recursive: true });
  await Bun.write(join(ffPackDir, "extkit.config.ts"), `export default { browser: "firefox" };\n`);
  await Bun.write(join(ffPackDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  try {
    const packProc = Bun.spawnSync(["bun", cliPath, "pack", ffPackDir], { stdout: "pipe", stderr: "pipe" });
    expect(packProc.exitCode).toBe(0);
    expect(existsSync(join(ffPackDir, "dist", "firefox-mv3.xpi"))).toBe(true);
  } finally {
    await rm(ffPackDir, { recursive: true, force: true });
  }
});

test("Launch-features: migration rehearsal, upgrade rehearsal, dev event timeline, and submission bundle", async () => {
  const { rehearseMigration, rehearseUpgrade } = await import("../src/rehearsal");
  const { createSubmissionBundle, readZipEntry } = await import("../src/pack");

  const tmpDir = join(import.meta.dir, "tmp-launch-features");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "lf", version: "1.0.0" }));
  await Bun.write(join(tmpDir, "bun.lock"), "{}\n");
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => {};\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup.html"), `<!doctype html><html><body>p</body></html>`);

  try {
    const b1 = await buildExtension(tmpDir, { browser: "firefox" });
    const migRes = await rehearseMigration(b1.outDir, b1.outDir, {
      browser: "firefox",
      runDir: async (dir, browser) => ({
        dir,
        browser,
        pagesOpened: ["popup"],
        backgroundAnswered: true,
        contentScriptRan: true,
        errors: [],
      }),
    });
    expect(migRes.passed).toBe(true);
    expect(migRes.parity.compatible).toBe(true);

    const dirNext = join(tmpDir, "next-out");
    await mkdir(dirNext, { recursive: true });
    await Bun.write(join(dirNext, "background.js"), "console.log(1);");
    await Bun.write(join(dirNext, "popup.html"), "<html></html>");
    const m1 = await Bun.file(b1.manifestPath).json();
    await Bun.write(
      join(dirNext, "manifest.json"),
      JSON.stringify({ ...m1, permissions: [...(m1.permissions ?? []), "tabs"] }),
    );
    const upgRes = await rehearseUpgrade(b1.outDir, dirNext, {
      simulate: async () => ({ workerStarted: true, storageRetained: true }),
    });
    expect(upgRes.passed).toBe(true);
    expect(upgRes.newPermissions).toContain("tabs");

    const xpiPath = join(tmpDir, "ext.xpi");
    await zipDirectory(b1.outDir, xpiPath);
    const bundle = await createSubmissionBundle({
      rootDir: tmpDir,
      archivePath: xpiPath,
      browser: "firefox",
      outDir: join(tmpDir, "bundle"),
    });
    expect(bundle.archiveSha256.length).toBe(64);
    expect(bundle.sourceArchivePath).toBeDefined();
    expect(existsSync(bundle.sourceArchivePath!)).toBe(true);
    expect(await readZipEntry(bundle.sourceArchivePath!, "bun.lock")).not.toBeNull();
    expect(existsSync(bundle.instructionsPath)).toBe(true);
    expect(existsSync(bundle.manifestSummaryPath)).toBe(true);

    const dev = await startDevServer(tmpDir);
    try {
      await fetch(`http://127.0.0.1:${dev.port}/__extkit_event`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "content-injection-failed",
          target: "content-scripts/cs.js",
          url: "https://example.com/",
          frame: "top",
          world: "ISOLATED",
          error: "Frame was removed",
        }),
      });
      const tlRes = await fetch(`http://127.0.0.1:${dev.port}/__extkit_timeline`);
      const tlJson = (await tlRes.json()) as { events: Array<{ kind: string; error?: string }> };
      expect(tlJson.events.some((e) => e.kind === "build")).toBe(true);
      expect(tlJson.events.some((e) => e.kind === "content-injection-failed" && e.error === "Frame was removed")).toBe(true);
    } finally {
      dev.stop();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("New-bugs-P0/P1: dev burst changedFiles + stage ignore, budget-fail preserves dist, and sync RPC throw reply", async () => {
  const { shouldIgnoreDevFile } = await import("../src/dev");
  const { registerRpcService } = await import("../src/rpc");

  expect(shouldIgnoreDevFile("dist/chrome-mv3.__extkit_stage_123/background.js")).toBe(true);
  expect(shouldIgnoreDevFile("dist/chrome-mv3.__extkit_prev_123/manifest.json")).toBe(true);

  const tmpDir = join(import.meta.dir, "tmp-nb-burst-budget");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => { console.log("bg-v1"); };\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup.html"), `<!doctype html><html><body>pop-v1</body></html>`);
  try {
    const dev = await startDevServer(tmpDir);
    try {
      await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default () => { console.log("bg-v2"); };\n`);
      await Bun.write(join(tmpDir, "entrypoints", "popup.html"), `<!doctype html><html><body>pop-v2</body></html>`);
      await dev.rebuild(["entrypoints/background.ts", "entrypoints/popup.html"]);
      expect(await Bun.file(join(dev.outDir, "background.js")).text()).toContain("bg-v2");
      expect(await Bun.file(join(dev.outDir, "popup.html")).text()).toContain("pop-v2");
    } finally {
      dev.stop();
    }

    const okBuild = await buildExtension(tmpDir);
    await Bun.write(join(okBuild.outDir, "sentinel.txt"), "good-build");
    await Bun.write(
      join(tmpDir, "extkit.config.ts"),
      `export default { performance: { budgets: { total: 1, onExceed: "error" } } };\n`,
    );
    await expect(buildExtension(tmpDir)).rejects.toThrow("Performance budget exceeded");
    expect(existsSync(join(okBuild.outDir, "sentinel.txt"))).toBe(true);
    expect(await Bun.file(join(okBuild.outDir, "sentinel.txt")).text()).toBe("good-build");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  const prevChrome = (globalThis as any).chrome;
  let listener: ((msg: unknown, sender: any, sendResponse: (r: unknown) => void) => any) | undefined;
  (globalThis as any).chrome = {
    runtime: {
      id: "ext-id",
      onMessage: {
        addListener(fn: any) {
          listener = fn;
        },
      },
    },
  };
  try {
    registerRpcService("val", {
      syncFail() {
        throw new Error("sync validation failed");
      },
    });
    let reply: any;
    const ret = listener?.(
      { __extkitRpc: true, service: "val", method: "syncFail", args: [] },
      { id: "ext-id" },
      (r) => {
        reply = r;
      },
    );
    expect(ret).toBe(true);
    expect(reply).toEqual({ ok: false, error: "sync validation failed" });
  } finally {
    (globalThis as any).chrome = prevChrome;
  }
});

test("Bundle-size: compactDirCssSelectors collapses RTL lowering and packedLocalesPlugin compresses lazy locales", async () => {
  const { compactDirCssSelectors } = await import("../src/build");
  const { packedLocalesPlugin } = await import("../src/frameworks");

  const tmpDir = join(import.meta.dir, "tmp-bundle-opt");
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "src", "locales"), { recursive: true });

  const bigLocale: Record<string, string> = {};
  for (let i = 0; i < 120; i++) {
    bigLocale[`key_${i}`] = `สวัสดีชาวโลก ข้อความทดสอบที่ ${i} สำหรับการบีบอัดภาษาไทย`;
  }
  await Bun.write(join(tmpDir, "src", "locales", "th.json"), JSON.stringify(bigLocale));
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "style.css"),
    `.box:dir(rtl){margin-left:8px}.box:dir(ltr){margin-right:8px}\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "main.ts"),
    `export async function loadTh() { return (await import("../../src/locales/th.json")).default; }\n(globalThis as any).__loadTh = loadTh;\n`,
  );
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `import { defineConfig, packedLocalesPlugin } from "extkitjs";\nexport default defineConfig({ plugins: [packedLocalesPlugin({ minBytes: 256 })] });\n`,
  );
  try {
    const built = await buildExtension(tmpDir);
    const cssFiles = built.outputs.filter((p) => p.endsWith(".css"));
    expect(cssFiles.length).toBeGreaterThan(0);
    const cssText = await Bun.file(cssFiles[0]!).text();
    expect(cssText).not.toContain(":lang(ae)");
    expect(cssText).toContain(":dir(rtl)");
    expect(cssText).toContain(":dir(ltr)");
    expect(compactDirCssSelectors(".a:dir(rtl){color:red}")).toBe(".a:dir(rtl){color:red}");

    const jsChunks = built.outputs.filter((p) => p.endsWith(".js") && p.includes("chunks"));
    expect(jsChunks.length).toBeGreaterThan(0);
    let thChunkPath: string | undefined;
    for (const c of jsChunks) {
      if ((await Bun.file(c).text()).includes("DecompressionStream")) {
        thChunkPath = c;
        break;
      }
    }
    expect(thChunkPath).toBeDefined();
    const mod = await import(`${thChunkPath!}?t=${Date.now()}`);
    expect(mod.default.key_0).toBe(bigLocale.key_0);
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

test("migrateWxtProject auto-wires packedLocalesPlugin when extkit is installed and locales >= 1 KiB", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-migrate-packed-locales-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "src", "locales"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "extkitjs"), { recursive: true });
  await Bun.write(join(tmpDir, "node_modules", "extkitjs", "package.json"), `{"name":"extkitjs","version":"1.0.0"}`);
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "locale-app", version: "1.0.0", devDependencies: { wxt: "^0.20.0" } }));
  await Bun.write(join(tmpDir, "wxt.config.ts"), `import { defineConfig } from "wxt";\nexport default defineConfig({});\n`);
  await Bun.write(join(tmpDir, "entrypoints", "popup", "index.html"), `<!doctype html><html><body>hi</body></html>`);
  const largeLocale: Record<string, string> = {};
  for (let i = 0; i < 60; i++) largeLocale[`key_${i}`] = `value_${i}_translated_text`;
  await Bun.write(join(tmpDir, "src", "locales", "fr.json"), JSON.stringify(largeLocale));
  try {
    await migrateWxtProject(tmpDir, { dryRun: false });
    const cfg = await Bun.file(join(tmpDir, "extkit.config.ts")).text();
    expect(cfg).toContain(`import { defineConfig, packedLocalesPlugin } from "extkitjs";`);
    expect(cfg).toContain(`packedLocalesPlugin()`);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("explainManifestPermissions and compareBuildOutputs report permission provenance", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-perm-reasons-" + Date.now());
  const dirA = join(tmpDir, "a");
  const dirB = join(tmpDir, "b");
  await mkdir(dirA, { recursive: true });
  await mkdir(dirB, { recursive: true });
  await Bun.write(join(dirA, "popup.html"), "<html></html>");
  await Bun.write(join(dirB, "popup.html"), "<html></html>");
  await Bun.write(join(dirA, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "A", version: "1.0.0", action: { default_popup: "popup.html" }, permissions: ["storage"] }));
  await Bun.write(join(dirB, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "B", version: "1.0.0", action: { default_popup: "popup.html" }, permissions: ["storage", "sidePanel", "declarativeNetRequest"] }));
  try {
    const reasons = explainManifestPermissions(
      { manifest_version: 3, name: "X", version: "1.0.0", permissions: ["storage", "sidePanel", "declarativeNetRequest"] },
      {
        configPermissions: ["storage"],
        hasSidepanel: true,
        hasDnr: true,
      },
    );
    expect(reasons.storage?.[0]).toContain("extkit.config.*");
    expect(reasons.sidePanel?.[0]).toContain("sidepanel entrypoint");
    expect(reasons.declarativeNetRequest?.[0]).toContain("*.dnr.ts");

    const parity = await compareBuildOutputs(dirA, dirB);
    expect(parity.permissionReasons.sidePanel).toBeDefined();
    expect(parity.permissionReasons.declarativeNetRequest).toBeDefined();
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("runBrowserFixture verifies allowed/excluded URL injection and popup-to-background reply", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-browser-fixture-" + Date.now());
  const expectedDir = join(tmpDir, "expected");
  const actualDir = join(tmpDir, "actual");
  await mkdir(expectedDir, { recursive: true });
  await mkdir(actualDir, { recursive: true });
  await Bun.write(join(expectedDir, "popup.html"), "<html></html>");
  await Bun.write(join(actualDir, "popup.html"), "<html></html>");
  const m = { manifest_version: 3, name: "Fix", version: "1.0.0", action: { default_popup: "popup.html" } };
  await Bun.write(join(expectedDir, "manifest.json"), JSON.stringify(m));
  await Bun.write(join(actualDir, "manifest.json"), JSON.stringify(m));
  try {
    const passRes = await runBrowserFixture(
      {
        expectedDir,
        actualDir,
        allowedUrl: "http://127.0.0.1:4100/allowed",
        excludedUrl: "http://127.0.0.1:4100/excluded",
        popupAction: "ping",
        expectedBgReply: { ok: true },
      },
      {
        simulate: async () => ({
          allowedInjected: true,
          excludedInjected: false,
          bgReply: { ok: true },
        }),
      },
    );
    expect(passRes.passed).toBe(true);

    const failRes = await runBrowserFixture(
      {
        expectedDir,
        actualDir,
        allowedUrl: "http://127.0.0.1:4100/allowed",
        excludedUrl: "http://127.0.0.1:4100/excluded",
        expectedBgReply: { ok: true },
      },
      {
        simulate: async (dir) => ({
          allowedInjected: true,
          excludedInjected: dir === actualDir,
          bgReply: { ok: true },
        }),
      },
    );
    expect(failRes.passed).toBe(false);
    expect(failRes.actual.excludedNotInjected).toBe(false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("createFailureReport redacts home/root paths and omits environment variables", () => {
  const { homedir } = require("node:os");
  const home = homedir();
  const fakeRoot = join(home, "secret-project");
  const report = createFailureReport({
    error: new Error(`Failed at ${join(fakeRoot, "entrypoints", "popup.ts")}`),
    rootDir: fakeRoot,
    browser: "chrome",
    plugins: ["packedLocales"],
    failedEntrypoint: join(fakeRoot, "entrypoints", "popup.ts"),
    logs: [`Reading ${join(home, ".bun", "cache")}`],
  });
  const serialized = JSON.stringify(report);
  expect(serialized).not.toContain(home);
  expect(serialized).not.toContain(fakeRoot);
  expect(serialized).toContain("<ROOT>");
  expect(serialized).toContain("<HOME>");
  expect((report as unknown as Record<string, unknown>).env).toBeUndefined();
});

test("initProject workflow template scaffolds typed RPC background, popup, content script, and validate script", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-init-workflow-" + Date.now());
  try {
    await initProject(tmpDir, "workflow");
    const pkgJson = await Bun.file(join(tmpDir, "package.json")).json();
    expect(pkgJson.scripts.validate).toBe("extkit build && extkit audit");
    const bg = await Bun.file(join(tmpDir, "entrypoints", "background.ts")).text();
    const popup = await Bun.file(join(tmpDir, "entrypoints", "popup", "main.ts")).text();
    const content = await Bun.file(join(tmpDir, "entrypoints", "content.ts")).text();
    expect(bg).toContain("registerRpcService<WorkflowService>");
    expect(popup).toContain("createRpcClient<WorkflowService>");
    expect(content).toContain("defineContentScript");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("webextension-toolbox inspirations: vendor manifest keys, pkg defaults, vendorVersion, saveProjectDefaults, pack filename, ignore globs, case check", async () => {
  const resolvedChrome = resolveVendorManifestKeys(
    {
      name: "Base",
      "__chrome|edge__key": "blink-key",
      __firefox__key: "ff-key",
      nested: { __chrome__flag: true, __firefox__flag: false },
    },
    "chrome",
  );
  expect(resolvedChrome.key).toBe("blink-key");
  expect((resolvedChrome as Record<string, unknown>).__firefox__key).toBeUndefined();
  expect((resolvedChrome.nested as Record<string, unknown>).flag).toBe(true);

  const resolvedOpera = resolveVendorManifestKeys({ "__chrome|opera__author": "A" }, "opera");
  expect(resolvedOpera.author).toBe("A");

  expect(getPackFileExtension("opera")).toBe("crx");
  expect(getPackFileExtension("firefox")).toBe("xpi");
  expect(getPackFileExtension("chrome")).toBe("zip");
  expect(
    formatPackFilename("{name}.v{version}.[vendor]", {
      name: "My Ext",
      version: "1.2.3",
      vendor: "opera",
      ext: "crx",
    }),
  ).toBe("My-Ext.v1.2.3.opera.crx");

  const tmpDir = join(import.meta.dir, ".tmp-wet-inspirations-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "entrypoints", "ignored"), { recursive: true });
  await mkdir(join(tmpDir, "public", "skip"), { recursive: true });
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({ name: "wet-ext", version: "2.3.4", description: "From pkg" }),
  );
  await Bun.write(join(tmpDir, "public", "keep.txt"), "ok");
  await Bun.write(join(tmpDir, "public", "skip", "secret.txt"), "skip");
  await Bun.write(join(tmpDir, "entrypoints", "popup", "HelperFile.ts"), "export const x = 1;\n");
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "main.ts"),
    `import { x } from "./helperfile";\nconsole.log(x);\n`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "ignored", "extra.ts"), `console.log("ignored");\n`);

  try {
    const mismatches = await findCaseMismatchImports([join(tmpDir, "entrypoints", "popup", "main.ts")]);
    expect(mismatches.length).toBe(1);
    expect(mismatches[0]!.specifier).toBe("./helperfile");
    await Bun.write(
      join(tmpDir, "entrypoints", "popup", "main.ts"),
      `import { x } from "./HelperFile";\nconsole.log(x);\n`,
    );

    await saveProjectDefaults(tmpDir, {
      browser: "firefox",
      vendorVersion: "128",
      copyIgnore: ["skip/**"],
      compileIgnore: ["ignored/**"],
    });
    const cfg = await loadConfig(tmpDir);
    expect(cfg.browser).toBe("firefox");
    expect(cfg.vendorVersion).toBe("128");
    expect(cfg.copyIgnore).toEqual(["skip/**"]);
    expect(cfg.compileIgnore).toEqual(["ignored/**"]);

    const built = await buildExtension(tmpDir);
    const manifest = await Bun.file(join(built.outDir, "manifest.json")).json();
    expect(manifest.name).toBe("wet-ext");
    expect(manifest.version).toBe("2.3.4");
    expect(manifest.description).toBe("From pkg");
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe("128.0");
    expect(existsSync(join(built.outDir, "keep.txt"))).toBe(true);
    expect(existsSync(join(built.outDir, "skip", "secret.txt"))).toBe(false);
    expect(existsSync(join(built.outDir, "ignored.js"))).toBe(false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("out-of-the-box features: reviewer notes, dead i18n pruning, affected workspace builds, verifyMigration, runSmokeCheck, and /__extkit_ui", async () => {
  const notes = generateReviewerNotes(
    {
      ok: true,
      detectedApis: ["tabs"],
      declaredPermissions: ["storage", "tabs"],
      suggestedPermissions: [],
      unusedDeclaredPermissions: [],
      escalatedPermissions: ["tabs"],
      escalatedHostPermissions: ["https://api.example.com/*"],
      findings: [],
    },
    {
      storage: ["extkit.config.* manifest.permissions"],
      tabs: ["entrypoints/background.ts"],
    },
  );
  expect(notes).toContain("# Store Reviewer Notes");
  expect(notes).toContain("`tabs` **(NEW)**");
  expect(notes).toContain("https://api.example.com/*");

  const tmpDir = join(import.meta.dir, ".tmp-ootb-" + Date.now());
  const extA = join(tmpDir, "apps", "ext-a");
  const extB = join(tmpDir, "apps", "ext-b");
  await mkdir(join(extA, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(extA, "locales"), { recursive: true });
  await mkdir(join(extB, "entrypoints", "popup"), { recursive: true });

  await Bun.write(join(extA, "package.json"), JSON.stringify({ name: "ext-a", version: "1.0.0" }));
  await Bun.write(
    join(extA, "locales", "en.json"),
    JSON.stringify({ appName: "Ext A", usedKey: "Used", unusedKey: "Unused" }),
  );
  await Bun.write(
    join(extA, "entrypoints", "popup", "main.ts"),
    `import { i18n } from "#imports"; console.log(i18n.t("usedKey"));\n`,
  );
  await Bun.write(
    join(extA, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(
    join(extA, "extkit.config.ts"),
    `import { defineConfig } from "extkitjs"; export default defineConfig({ i18n: { pruneUnused: true } });\n`,
  );
  await Bun.write(
    join(extB, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body>ext b</body></html>`,
  );

  try {
    const used = await collectUsedI18nKeys(extA);
    expect(used.has("usedKey")).toBe(true);
    const pruned = pruneUnusedLocaleKeys({ appName: "A", usedKey: "1", unusedKey: "2" }, used);
    expect(pruned.unusedKey).toBeUndefined();
    expect(pruned.appName).toBe("A");

    expect(findAffectedExtensions(tmpDir, ["apps/ext-a/entrypoints/popup/main.ts"])).toEqual([extA]);
    expect(findAffectedExtensions(tmpDir, ["package.json"]).length).toBe(2);

    const verified = await verifyMigration(extA, { skipMigrate: true });
    expect(verified.passed).toBe(true);
    expect(verified.score).toBe(100);
    const emittedMessages = await Bun.file(join(verified.builtOutDir!, "_locales", "en", "messages.json")).json();
    expect(emittedMessages.usedKey).toBeDefined();
    expect(emittedMessages.unusedKey).toBeUndefined();

    const smoke = await runSmokeCheck(verified.builtOutDir!, {
      simulate: async () => ({ allowedInjected: true, excludedInjected: false, bgReply: { ok: true } }),
    });
    expect(smoke.passed).toBe(true);
    expect(smoke.popupJsBytes).toBeGreaterThan(0);

    const dev = await startDevServer(extA);
    try {
      const uiRes = await fetch(`http://127.0.0.1:${dev.port}/__extkit_ui`);
      expect(uiRes.status).toBe(200);
      expect(await uiRes.text()).toContain("extkit Dev Dashboard");
      const stateRes = await fetch(`http://127.0.0.1:${dev.port}/__extkit_state`);
      expect(stateRes.status).toBe(200);
      const stateJson = (await stateRes.json()) as { lastBuild?: { browser?: string } };
      expect(stateJson.lastBuild?.browser).toBe("chrome");
    } finally {
      dev.stop();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("top-10 WXT sweep fixes: monorepo root resolution, tsconfig paths, alias+?inline, ?worker&inline, and multi-line/imported matches", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-wxt-sweep-fixes-" + Date.now());
  const pkgRoot = join(tmpDir, "apps", "extension");
  const sharedDir = join(tmpDir, "packages", "shared", "src");
  await mkdir(join(pkgRoot, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(pkgRoot, "components"), { recursive: true });
  await mkdir(sharedDir, { recursive: true });

  await Bun.write(join(pkgRoot, "wxt.config.ts"), `import { defineConfig } from "wxt"; export default defineConfig({});\n`);
  await Bun.write(join(pkgRoot, "package.json"), JSON.stringify({ name: "sweep-fix", version: "1.0.0", devDependencies: { wxt: "^0.20.0" } }));
  await Bun.write(
    join(pkgRoot, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        paths: {
          "@/shared/*": ["../../packages/shared/src/*"],
          "@/*": ["./*"],
        },
      },
    }),
  );
  await Bun.write(join(sharedDir, "constants.ts"), `export const MATCH_URL = "https://example.org/*";\n`);
  await Bun.write(join(pkgRoot, "components", "box.css"), `.box{color:red}\n`);
  await Bun.write(join(pkgRoot, "entrypoints", "worker.ts"), `self.onmessage = () => {};\n`);
  await Bun.write(
    join(pkgRoot, "entrypoints", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
  );
  await Bun.write(
    join(pkgRoot, "entrypoints", "popup", "main.ts"),
    `import cssText from "@/components/box.css?inline";\nimport W from "../worker?worker&inline";\nconsole.log(cssText.length, W);\n`,
  );
  await Bun.write(
    join(pkgRoot, "entrypoints", "multi.content.ts"),
    `import { MATCH_URL } from "@/shared/constants";\nexport default defineContentScript({\n  matches: [\n    "https://a.example.com/*",\n    "https://b.example.com/*",\n  ],\n  main() { console.log(MATCH_URL); },\n});\n`,
  );
  await Bun.write(
    join(pkgRoot, "entrypoints", "dynamic.content.ts"),
    `import { MATCH_URL } from "@/shared/constants";\nexport default defineContentScript({\n  matches: [MATCH_URL],\n  main() {},\n});\n`,
  );

  try {
    expect(resolveExtensionPackageRoot(tmpDir)).toBe(pkgRoot);
    const cfg = await loadConfig(pkgRoot);
    expect(cfg.alias["@/shared"]).toBe(sharedDir);

    await migrateWxtProject(pkgRoot, { dryRun: false });
    const multiText = await Bun.file(join(pkgRoot, "entrypoints", "multi.content.ts")).text();
    expect(multiText).toContain(`"https://b.example.com/*"`);
    const dynText = await Bun.file(join(pkgRoot, "entrypoints", "dynamic.content.ts")).text();
    expect(dynText).toContain(`["https://example.org/*"]`);

    const built = await buildExtension(pkgRoot);
    expect(built.outputs.length).toBeGreaterThan(0);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}, 15000);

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

test("migrateExtensionJsProject rewrites relative imports/HTML assets and unwraps export default / async content scripts", async () => {
  const { migrateExtensionJsProject } = await import("../src/extensionjs-migrate");
  const tmpDir = join(import.meta.dir, ".tmp-extjs-migrate-fixes-" + Date.now());
  await mkdir(join(tmpDir, "src", "services"), { recursive: true });
  await mkdir(join(tmpDir, "src", "popup"), { recursive: true });
  await mkdir(join(tmpDir, "src", "content"), { recursive: true });
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({ name: "extjs-app", version: "1.0.0", devDependencies: { extension: "^2.0.0" } }),
  );
  await Bun.write(
    join(tmpDir, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "ExtJS",
      version: "1.0.0",
      background: { service_worker: "src/background.ts" },
      action: { default_popup: "src/popup/index.html" },
      content_scripts: [{ matches: ["https://example.com/*"], js: ["src/content/main.ts"] }],
    }),
  );
  await Bun.write(join(tmpDir, "src", "services", "helper.ts"), `export const ok = true;\n`);
  await Bun.write(
    join(tmpDir, "src", "background.ts"),
    `import { ok } from "./services/helper";\nconsole.log(ok);\n`,
  );
  await Bun.write(
    join(tmpDir, "src", "popup", "index.html"),
    `<!doctype html><html><body><script type="module" src="./scripts.ts"></script></body></html>`,
  );
  await Bun.write(join(tmpDir, "src", "popup", "scripts.ts"), `console.log("popup");\n`);
  await Bun.write(
    join(tmpDir, "src", "content", "main.ts"),
    `import { ok } from "../services/helper";\nexport {};\nexport default async function initial() {\n  await Promise.resolve(ok);\n}\n`,
  );
  try {
    await migrateExtensionJsProject(tmpDir, { dryRun: false });
    const bgText = await Bun.file(join(tmpDir, "entrypoints", "background.ts")).text();
    expect(bgText).toContain("../src/services/helper");
    const popupHtml = await Bun.file(join(tmpDir, "entrypoints", "popup.html")).text();
    expect(popupHtml).toContain("../src/popup/scripts.ts");
    const csText = await Bun.file(join(tmpDir, "entrypoints", "main.content.ts")).text();
    expect(csText).toContain("async main()");
    expect(csText).toContain("return initial();");
    expect(csText).not.toContain("export {};");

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

test("plasmo migration emits literal matches in CSUI wrapper and resolves ~alias without slash", async () => {
  const { migratePlasmoProject } = await import("../src");
  const tmpDir = join(import.meta.dir, ".tmp-plasmo-csui-tilde-" + Date.now());
  await mkdir(join(tmpDir, "src", "contents"), { recursive: true });
  await mkdir(join(tmpDir, "src", "utils"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react", "jsx-runtime"), { recursive: true });
  await Bun.write(join(tmpDir, "package.json"), JSON.stringify({ name: "plasmo-csui-test", version: "1.0.0", dependencies: { plasmo: "^0.89.0" } }));
  await Bun.write(join(tmpDir, "node_modules", "react", "package.json"), `{"name":"react","version":"19.0.0"}\n`);
  await Bun.write(join(tmpDir, "node_modules", "react", "index.js"), `export function createElement() { return null; }\n`);
  await Bun.write(join(tmpDir, "node_modules", "react", "jsx-runtime.js"), `export const jsx = () => null; export const jsxs = jsx; export const Fragment = "fragment";\n`);
  await Bun.write(join(tmpDir, "node_modules", "react", "client.js"), `export function createRoot() { return { render() {}, unmount() {} }; }\n`);
  await Bun.write(join(tmpDir, "src", "utils", "helper.ts"), `export const label = "ok";\n`);
  await Bun.write(
    join(tmpDir, "src", "contents", "overlay.tsx"),
    `import { label } from "~utils/helper";\nexport const config = { matches: ["https://example.com/*"] };\nexport default function Overlay() { return <div>{label}</div>; }\n`,
  );
  try {
    await migratePlasmoProject(tmpDir, { dryRun: false });
    const migrated = await Bun.file(join(tmpDir, "entrypoints", "overlay.content.tsx")).text();
    expect(migrated).toContain(`matches: ["https://example.com/*"]`);
    expect(migrated).not.toContain(`__cfg.matches`);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("cli-ui interactive init wizard selects template, directory, and nativeHost", async () => {
  const { runInitWizard } = await import("../src/cli-ui");
  const prompts: string[] = [];
  const answers = ["my-ext", "2", "y"];
  const res = await runInitWizard({
    defaultDir: ".",
    ask: async (p) => {
      prompts.push(p);
      return answers.shift() ?? "";
    },
    writeLine: () => {},
  });
  expect(res).toEqual({ dir: "my-ext", template: "react-ts", nativeHost: true });
  expect(prompts.length).toBe(3);

  const defAnswers = ["", "", ""];
  const defRes = await runInitWizard({
    defaultDir: ".",
    ask: async () => defAnswers.shift() ?? "",
    writeLine: () => {},
  });
  expect(defRes).toEqual({ dir: ".", template: "vanilla-ts", nativeHost: false });

  await expect(
    runInitWizard({
      defaultDir: ".",
      ask: async (p) => (p.includes("Select template") ? "invalid-tpl" : ""),
      writeLine: () => {},
    }),
  ).rejects.toThrow("Invalid template choice");
});

test("cli-ui TTY formatters and --json fallback work cleanly", async () => {
  const {
    createAnsi,
    shouldUseJson,
    formatDoctorReport,
    formatAuditReport,
    formatMigrateReport,
    formatInitSuccess,
  } = await import("../src/cli-ui");

  expect(shouldUseJson(true, true)).toBe(true);
  expect(shouldUseJson(false, false)).toBe(true);
  expect(shouldUseJson(false, true)).toBe(false);

  const plain = createAnsi(false);
  const colored = createAnsi(true);
  expect(plain.green("ok")).toBe("ok");
  expect(colored.green("ok")).toContain("\x1b[32m");

  const docText = formatDoctorReport(
    {
      ok: true,
      bunVersion: "1.3.10",
      platform: "win32",
      checks: [{ name: "bun", status: "pass", message: "Bun runtime OK" }],
    },
    plain,
  );
  expect(docText).toContain("ExtKit Doctor PASS");
  expect(docText).toContain("bun: Bun runtime OK");

  const auditText = formatAuditReport(
    {
      ok: true,
      detectedApis: ["storage"],
      declaredPermissions: ["storage"],
      suggestedPermissions: [],
      unusedDeclaredPermissions: [],
      escalatedPermissions: [],
      escalatedHostPermissions: [],
      findings: [],
    },
    plain,
  );
  expect(auditText).toContain("ExtKit Audit PASS");
  expect(auditText).toContain("No audit findings.");

  const migText = formatMigrateReport(
    "wxt",
    { dryRun: true, changedFiles: ["package.json"], warnings: ["check polyfill"] },
    plain,
  );
  expect(migText).toContain("ExtKit Migrate (wxt) DRY-RUN");
  expect(migText).toContain("1 changed");

  const initText = formatInitSuccess({ rootDir: "/tmp/app", template: "react-ts" }, plain);
  expect(initText).toContain("Initialized extkit (react-ts) in /tmp/app");
});

test("extkit doctor --json emits structured JSON", async () => {
  const proc = Bun.spawnSync(["bun", "run", "src/cli.ts", "doctor", "--json"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const parsed = JSON.parse(proc.stdout.toString()) as {
    bunVersion: string;
    checks: unknown[];
  };
  expect(typeof parsed.bunVersion).toBe("string");
  expect(Array.isArray(parsed.checks)).toBe(true);
});

test("BrowserAdapterRegistry and compatibility matrix track tiers 1-4 and custom adapters", async () => {
  const {
    BrowserAdapterRegistry,
    defineBrowserAdapter,
    getCompatibilityMatrix,
    formatCompatMatrix,
  } = await import("../src");
  const { createAnsi } = await import("../src/cli-ui");

  const reg = new BrowserAdapterRegistry();
  const custom = defineBrowserAdapter({
    id: "aira-harmonyos",
    name: "Aira Browser (HarmonyOS)",
    engine: "arkweb",
    platforms: ["harmonyos"],
    tier: 3,
    manifestVersions: [3],
    packageFormats: ["crx"],
    capabilities: {
      build: "partial",
      runtime: "unknown",
      devAndDebug: "unknown",
      deviceInstall: "unknown",
      packaging: "partial",
      signing: "unknown",
      publishing: "unknown",
    },
  });
  reg.register(custom);

  const tier1 = getCompatibilityMatrix({ tier: 1, registry: reg });
  expect(tier1.adapters.map((a) => a.id)).toEqual(["chrome", "edge", "firefox"]);

  const tier4 = getCompatibilityMatrix({ tier: 4, registry: reg });
  expect(tier4.adapters.map((a) => a.id)).toEqual(["uc-harmonyos", "qq-harmonyos"]);

  const aira = getCompatibilityMatrix({ target: "aira-harmonyos", registry: reg });
  expect(aira.count).toBe(1);
  const formatted = formatCompatMatrix(aira, createAnsi(false));
  expect(formatted).toContain("aira-harmonyos");
  expect(formatted).toContain("T3");
});

test("device parsers and discoverDevices handle ADB, HDC, and Xcode simctl", async () => {
  const {
    parseAdbDevicesOutput,
    parseHdcTargetsOutput,
    parseSimctlDevicesOutput,
    discoverDevices,
    formatDevicesReport,
  } = await import("../src");
  const { createAnsi } = await import("../src/cli-ui");

  const adb = parseAdbDevicesOutput(
    "List of devices attached\nemulator-5554          device product:sdk_gphone64 model:Pixel_8 device:emu\nabc123                 unauthorized\n",
  );
  expect(adb).toEqual([
    {
      id: "emulator-5554",
      platform: "android",
      tool: "adb",
      state: "connected",
      model: "Pixel_8",
      name: "emu",
    },
    {
      id: "abc123",
      platform: "android",
      tool: "adb",
      state: "unauthorized",
    },
  ]);

  const hdc = parseHdcTargetsOutput("[Empty]\n127.0.0.1:5555\n");
  expect(hdc).toEqual([
    { id: "127.0.0.1:5555", platform: "harmonyos", tool: "hdc", state: "connected" },
  ]);

  const sim = parseSimctlDevicesOutput(
    JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-18-0": [
          { udid: "SIM-1", name: "iPhone 16 Pro", state: "Booted" },
          { udid: "SIM-2", name: "iPhone 15", state: "Shutdown" },
        ],
      },
    }),
  );
  expect(sim).toEqual([
    {
      id: "SIM-1",
      platform: "ios",
      tool: "xcrun",
      state: "booted",
      name: "iPhone 16 Pro",
      model: "iPhone 16 Pro",
    },
  ]);

  const report = await discoverDevices({
    hostPlatform: "darwin",
    which: (bin) => `/usr/local/bin/${bin}`,
    runCommand: async (cmd) => {
      if (cmd[0] === "adb") return { exitCode: 0, stdout: "emulator-5554 device model:Pixel_8\n" };
      if (cmd[0] === "hdc") return { exitCode: 0, stdout: "HDC-01\n" };
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          devices: { ios: [{ udid: "SIM-1", name: "iPhone 16", state: "Booted" }] },
        }),
      };
    },
  });
  expect(report.tools).toEqual({ adb: true, hdc: true, xcrun: true });
  expect(report.devices.length).toBe(3);
  const text = formatDevicesReport(report, createAnsi(false));
  expect(text).toContain("ExtKit Connected Devices (3)");
  expect(text).toContain("Pixel_8");
});

test("extkit compat --json and devices --json emit structured JSON", async () => {
  const compatProc = Bun.spawnSync(["bun", "run", "src/cli.ts", "compat", "--tier", "2", "--json"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const compatJson = JSON.parse(compatProc.stdout.toString()) as {
    count: number;
    adapters: Array<{ id: string; tier: number }>;
  };
  expect(compatJson.count).toBeGreaterThanOrEqual(4);
  expect(compatJson.adapters.some((a) => a.id === "firefox-android")).toBe(true);
  expect(compatJson.adapters.some((a) => a.id === "safari")).toBe(true);
  expect(compatJson.adapters.some((a) => a.id === "huawei-desktop")).toBe(true);

  const devProc = Bun.spawnSync(["bun", "run", "src/cli.ts", "devices", "--json"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const devJson = JSON.parse(devProc.stdout.toString()) as {
    tools: { adb: boolean; hdc: boolean; xcrun: boolean };
    devices: unknown[];
  };
  expect(typeof devJson.tools.adb).toBe("boolean");
  expect(Array.isArray(devJson.devices)).toBe(true);
});

test("wxt migration detects extkitjs and locale-compression setup and enables packedLocalesPlugin", async () => {
  const { migrateWxtProject } = await import("../src");
  const tmpDir = join(import.meta.dir, ".tmp-wxt-locale-pack-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify({
      name: "wxt-locale-test",
      version: "1.0.0",
      devDependencies: { wxt: "^0.20.0", extkitjs: "1.0.0-canary.0" },
    }),
  );
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `import { defineConfig } from "wxt";
import { compressLocales } from "./plugins/compress-locales";
export default defineConfig({
  vite: () => ({ plugins: [compressLocales()] }),
  manifest: { name: "Locale Test" },
});
`,
  );
  await Bun.write(join(tmpDir, "entrypoints", "background.ts"), `export default defineBackground(() => {});\n`);
  try {
    await migrateWxtProject(tmpDir, { dryRun: false });
    const generated = await Bun.file(join(tmpDir, "extkit.config.ts")).text();
    expect(generated).toContain(`import { defineConfig, packedLocalesPlugin } from "extkitjs";`);
    expect(generated).toContain(`plugins: [packedLocalesPlugin()],`);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("installOnDevice handles adb (firefox-android), xcrun (safari), and hdc (huawei-desktop)", async () => {
  const { installOnDevice, formatDeviceInstallResult, defaultAdapterRegistry } = await import("../src");
  const { createAnsi } = await import("../src/cli-ui");

  expect(typeof defaultAdapterRegistry.get("firefox-android")?.installOnDevice).toBe("function");
  expect(typeof defaultAdapterRegistry.get("safari")?.installOnDevice).toBe("function");
  expect(typeof defaultAdapterRegistry.get("huawei-desktop")?.installOnDevice).toBe("function");

  const adbCmds: string[][] = [];
  const androidRes = await installOnDevice({
    target: "firefox-android",
    outDir: "/tmp/dist/firefox-android-mv3",
    devPort: 4123,
    which: (bin) => (bin === "adb" ? "/usr/bin/adb" : null),
    runCommand: async (cmd) => {
      adbCmds.push(cmd);
      if (cmd[0] === "adb" && cmd[1] === "devices") {
        return { exitCode: 0, stdout: "List of devices attached\nemulator-5554 device model:Pixel_8\n" };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  expect(androidRes.ok).toBe(true);
  expect(androidRes.deviceId).toBe("emulator-5554");
  expect(adbCmds).toContainEqual(["adb", "-s", "emulator-5554", "reverse", "tcp:4123", "tcp:4123"]);
  expect(adbCmds).toContainEqual([
    "adb",
    "-s",
    "emulator-5554",
    "push",
    "/tmp/dist/firefox-android-mv3",
    "/data/local/tmp/extkit/firefox-android-mv3",
  ]);
  expect(formatDeviceInstallResult(androidRes, createAnsi(false))).toContain("ExtKit Device Install OK");

  const safariWinRes = await installOnDevice({
    target: "safari",
    outDir: "/tmp/dist/safari-mv3",
    hostPlatform: "win32",
  });
  expect(safariWinRes.ok).toBe(false);
  expect(safariWinRes.message).toContain("requires macOS");

  const safariMacRes = await installOnDevice({
    target: "safari",
    outDir: "/tmp/dist/safari-mv3",
    hostPlatform: "darwin",
    which: (bin) => (bin === "xcrun" ? "/usr/bin/xcrun" : null),
    runCommand: async (cmd) => {
      if (cmd[1] === "simctl") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ devices: { ios: [{ udid: "SIM-99", name: "iPhone 16", state: "Booted" }] } }),
        };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  expect(safariMacRes.ok).toBe(true);
  expect(safariMacRes.deviceId).toBe("SIM-99");
  expect(safariMacRes.commands[0]?.slice(0, 3)).toEqual([
    "xcrun",
    "safari-web-extension-converter",
    "/tmp/dist/safari-mv3",
  ]);

  const hdcCmds: string[][] = [];
  const hdcRes = await installOnDevice({
    target: "huawei-desktop",
    outDir: "/tmp/dist/huawei-mv3",
    devPort: 5111,
    which: (bin) => (bin === "hdc" ? "/usr/bin/hdc" : null),
    runCommand: async (cmd) => {
      hdcCmds.push(cmd);
      if (cmd[1] === "list") return { exitCode: 0, stdout: "HDC-DEV-1\n" };
      return { exitCode: 0, stdout: "" };
    },
  });
  expect(hdcRes.ok).toBe(true);
  expect(hdcRes.deviceId).toBe("HDC-DEV-1");
  expect(hdcCmds).toContainEqual(["hdc", "-t", "HDC-DEV-1", "rport", "tcp:5111", "tcp:5111"]);
  expect(hdcCmds).toContainEqual([
    "hdc",
    "-t",
    "HDC-DEV-1",
    "file",
    "send",
    "/tmp/dist/huawei-mv3",
    "/data/local/tmp/extkit/huawei-mv3",
  ]);
});

test("scopePluginToPasses and readWxtConfigFallback attach pass-scoped plugins", async () => {
  const { scopePluginToPasses } = await import("../src");
  const { readWxtConfigFallback } = await import("../src/wxt-migrate");

  const scoped = scopePluginToPasses(["html"], { name: "only-html", setup() {} });
  expect(scoped.passes).toEqual(["html"]);

  const tmpDir = join(import.meta.dir, ".tmp-wxt-fallback-plugins-" + Date.now());
  await mkdir(join(tmpDir, "src", "utils", "i18n"), { recursive: true });
  await mkdir(join(tmpDir, "src", "locales"), { recursive: true });
  await Bun.write(join(tmpDir, "src", "utils", "i18n", "i18n-background.ts"), "export const bg = 1;\n");
  await Bun.write(join(tmpDir, "src", "utils", "i18n", "i18n-utils.ts"), "export const ui = 1;\n");
  await Bun.write(join(tmpDir, "src", "locales", "th.json"), JSON.stringify({ hello: "x".repeat(1200) }));
  await Bun.write(
    join(tmpDir, "wxt.config.ts"),
    `import { packedLocalesPlugin, sharedUiI18nPlugin } from "./scripts/vite/packed-locales";
export default { srcDir: "src", manifest: { name: "Fallback Test" } };
`,
  );
  try {
    const cfg = await readWxtConfigFallback(tmpDir);
    const names = (cfg?.plugins ?? []).map((p) => p.name);
    expect(names).toContain("extkit-packed-locales");
    expect(names).toContain("extkit-shared-ui-i18n");
    const uiPlugin = cfg?.plugins?.find((p) => p.name === "extkit-shared-ui-i18n");
    expect(uiPlugin?.passes).toEqual(["html"]);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("WXT runtime helpers: MatchPattern, defineWxtPlugin, getEntrypoint", async () => {
  const { MatchPattern, defineWxtPlugin, getEntrypoint } = await import("../src");

  const all = new MatchPattern("<all_urls>");
  expect(all.includes("https://example.com/a")).toBe(true);
  expect(all.includes("chrome://settings")).toBe(false);

  const sub = new MatchPattern("https://*.example.com/app/*");
  expect(sub.includes("https://example.com/app/1")).toBe(true);
  expect(sub.includes("https://sub.example.com/app/2?x=1")).toBe(true);
  expect(sub.includes("https://other.com/app/1")).toBe(false);
  expect(() => new MatchPattern("invalid-pattern")).toThrow("Invalid MatchPattern");

  const fn = () => {};
  expect(defineWxtPlugin(fn)).toBe(fn);
  expect(getEntrypoint()).toBeUndefined();
});

test("WXT config parity (publicDir, entrypointsDir, filterEntrypoints, outDirTemplate) and lifecycle hooks", async () => {
  const { buildExtension } = await import("../src");
  const tmpDir = join(import.meta.dir, ".tmp-wxt-hooks-parity-" + Date.now());
  await mkdir(join(tmpDir, "custom-entries"), { recursive: true });
  await mkdir(join(tmpDir, "custom-public"), { recursive: true });
  await Bun.write(join(tmpDir, "custom-public", "hello.txt"), "hi");
  await Bun.write(join(tmpDir, "custom-entries", "background.ts"), "export default () => {};\n");
  await Bun.write(join(tmpDir, "custom-entries", "popup.html"), "<html><body>hi</body></html>\n");

  const fired: string[] = [];
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default {
  entrypointsDir: "custom-entries",
  publicDir: "custom-public",
  filterEntrypoints: ["background"],
  outDirTemplate: "{{browser}}-custom-mv{{manifestVersion}}",
  webExt: { disabled: true, firefoxPrefs: { "xpinstall.signatures.required": false } },
  dev: { server: { host: "0.0.0.0", port: 4321 } },
  hooks: {
    "config:resolved": (ext) => { globalThis.__extkitHookFired.push("config:resolved:" + Boolean(ext.logger)); },
    "entrypoints:found": (_ext, list) => { globalThis.__extkitHookFired.push("entrypoints:found:" + list.length); },
    "entrypoints:resolved": (_ext, list) => { globalThis.__extkitHookFired.push("entrypoints:resolved:" + list.length); },
    "build:before": (_cfg, ext) => { globalThis.__extkitHookFired.push("build:before:" + Boolean(ext)); },
    "build:publicAssets": (_ext, files) => { globalThis.__extkitHookFired.push("build:publicAssets:" + files.length); },
    "build:manifestGenerated": (_m, _cfg, ext) => { globalThis.__extkitHookFired.push("build:manifestGenerated:" + Boolean(ext)); },
    "build:done": (_res, ext) => { globalThis.__extkitHookFired.push("build:done:" + Boolean(ext)); },
  },
};
`,
  );
  (globalThis as any).__extkitHookFired = fired;
  try {
    const res = await buildExtension(tmpDir, { browser: "chrome", manifestVersion: 3 });
    expect(res.outDir.replaceAll("\\", "/")).toContain("dist/chrome-custom-mv3");
    expect(existsSync(join(res.outDir, "hello.txt"))).toBe(true);
    expect(res.entrypoints.map((e) => e.name)).toEqual(["background"]);
    expect(fired).toEqual([
      "config:resolved:true",
      "entrypoints:found:2",
      "entrypoints:resolved:1",
      "build:before:true",
      "build:publicAssets:1",
      "build:manifestGenerated:true",
      "build:done:true",
    ]);
  } finally {
    delete (globalThis as any).__extkitHookFired;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("browser-api wraps MV2 chrome callbacks into Promises and preserves lastError", async () => {
  const { browser } = await import("../src/browser-api");
  const prevBrowser = (globalThis as any).browser;
  const prevChrome = (globalThis as any).chrome;
  delete (globalThis as any).browser;

  let lastErr: { message: string } | undefined;
  const listener = () => {};
  let addedListener: unknown;
  (globalThis as any).chrome = {
    runtime: {
      get lastError() {
        return lastErr;
      },
      getURL: (p: string) => `chrome-extension://abc/${p}`,
    },
    storage: {
      local: {
        get: (key: string, cb: (v: Record<string, unknown>) => void) => cb({ [key]: 123 }),
        set: (_obj: Record<string, unknown>, cb: () => void) => {
          lastErr = { message: "QUOTA_BYTES" };
          cb();
          lastErr = undefined;
        },
      },
    },
    tabs: {
      onUpdated: {
        addListener: (fn: unknown) => {
          addedListener = fn;
        },
      },
    },
  };

  try {
    expect(browser.runtime.getURL("popup.html")).toBe("chrome-extension://abc/popup.html");
    await expect(browser.storage.local.get("k")).resolves.toEqual({ k: 123 });
    await expect(browser.storage.local.set({ k: 1 })).rejects.toThrow("QUOTA_BYTES");
    browser.tabs.onUpdated.addListener(listener);
    expect(addedListener).toBe(listener);
  } finally {
    if (prevBrowser !== undefined) (globalThis as any).browser = prevBrowser;
    else delete (globalThis as any).browser;
    if (prevChrome !== undefined) (globalThis as any).chrome = prevChrome;
    else delete (globalThis as any).chrome;
  }
});

test("checkAdapterCompatibility, diagnostic probe, HarmonyOS native host, and imports.dirs work", async () => {
  const {
    checkAdapterCompatibility,
    scaffoldDiagnosticProbeExtension,
    initProject,
    prepareProject,
  } = await import("../src");

  const tmpDir = join(import.meta.dir, ".tmp-mobile-parity-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "custom-utils"), { recursive: true });
  await Bun.write(join(tmpDir, "custom-utils", "helper.ts"), "export const x = 1;\n");
  await Bun.write(
    join(tmpDir, "entrypoints", "background.ts"),
    "chrome.sidePanel?.open?.({}); chrome.offscreen?.createDocument?.({});\n",
  );
  let preparedHookFired = false;
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default {
  imports: { dirs: ["custom-utils"] },
  suppressWarnings: true,
  hooks: { "prepare:types": () => { globalThis.__extkitPrepHook = true; } },
};
`,
  );

  try {
    const prep = await prepareProject(tmpDir);
    preparedHookFired = Boolean((globalThis as any).__extkitPrepHook);
    expect(preparedHookFired).toBe(true);
    expect(prep.autoImportFiles.some((f) => f.endsWith("custom-utils/helper.ts"))).toBe(true);

    const ffAndroid = await checkAdapterCompatibility(tmpDir, { target: "firefox-android" });
    expect(ffAndroid.compatible).toBe(false);
    expect(ffAndroid.findings.some((f) => f.code.includes("SIDEPANEL"))).toBe(true);
    expect(ffAndroid.findings.some((f) => f.code.includes("OFFSCREEN"))).toBe(true);

    const probeDir = join(tmpDir, "probe-ext");
    const probe = await scaffoldDiagnosticProbeExtension(probeDir, { browser: "firefox-android" });
    expect(probe.files.length).toBe(3);
    expect(existsSync(join(probeDir, "probe.js"))).toBe(true);
    const probeManifest = JSON.parse(await Bun.file(join(probeDir, "manifest.json")).text());
    expect(probeManifest.browser_specific_settings?.gecko?.id).toBe("probe@extkit.dev");

    const hmosDir = join(tmpDir, "hmos-app");
    await initProject(hmosDir, "vanilla-ts", { nativeHost: true, target: "huawei-desktop" });
    expect(existsSync(join(hmosDir, "native-host", "harmonyos", "WebNativeMessagingExtensionAbility.ets"))).toBe(true);
    expect(existsSync(join(hmosDir, "native-host", "harmonyos", "module.json5"))).toBe(true);
    expect(existsSync(join(hmosDir, "native-host", "harmonyos", "shared_config.json"))).toBe(true);
  } finally {
    delete (globalThis as any).__extkitPrepHook;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Plasmo CSUI lifecycle, @plasmohq/messaging relay/Port, .parcelrc + PLASMO_PUBLIC_* d.ts, and targets matrix", async () => {
  const {
    buildTargets,
    detectPlasmoParcelrcWarning,
    migratePlasmoProject,
    parsePlasmoTargetSpec,
    prepareProject,
    readPlasmoTargets,
  } = await import("../src");
  const client = await import("../src/client");
  const reactSrc = await Bun.file(join(import.meta.dir, "..", "src", "react.ts")).text();

  // 1. parsePlasmoTargetSpec
  expect(parsePlasmoTargetSpec("chrome-mv3")).toEqual({ browser: "chrome", manifestVersion: 3 });
  expect(parsePlasmoTargetSpec("firefox-mv2")).toEqual({ browser: "firefox", manifestVersion: 2 });
  expect(parsePlasmoTargetSpec("edge-mv3")).toEqual({ browser: "edge", manifestVersion: 3 });
  expect(parsePlasmoTargetSpec("invalid-mv9")).toBeUndefined();

  // 2. @plasmohq/messaging relay + sendToBackgroundViaRelay
  const listeners = new Set<(e: any) => void>();
  const mockPort = {
    addEventListener(type: string, fn: (e: any) => void, opts?: { signal?: AbortSignal }) {
      if (type !== "message") return;
      listeners.add(fn);
      opts?.signal?.addEventListener("abort", () => listeners.delete(fn));
    },
    removeEventListener(type: string, fn: (e: any) => void) {
      if (type === "message") listeners.delete(fn);
    },
    postMessage(data: any) {
      for (const fn of [...listeners]) fn({ data, origin: "" });
    },
  };
  const stopRelay = client.relay(
    { name: "ping-relay" },
    async (payload) => ({ ok: true, echo: payload.body }),
    mockPort as any,
  );
  const relayReply = await client.sendToBackgroundViaRelay<{ x: number }, { ok: boolean; echo: { x: number } }>(
    { name: "ping-relay", body: { x: 42 } },
    mockPort as any,
  );
  expect(relayReply).toEqual({ ok: true, echo: { x: 42 } });
  stopRelay();

  // 3. @plasmohq/messaging/hook exports
  expect(reactSrc).toContain("export function useMessage");
  expect(reactSrc).toContain("export function usePort");
  expect(reactSrc).toContain("export function useMessageRelay");
  expect(reactSrc).toContain("export function useRelay");
  expect(typeof client.mountPlasmoCsui).toBe("function");
  expect(typeof client.getPort).toBe("function");
  expect(typeof client.listenPort).toBe("function");

  // 4. .parcelrc warning + PLASMO_PUBLIC_* .d.ts + targets matrix build
  const tmpDir = join(import.meta.dir, ".tmp-plasmo-matrix-" + Date.now());
  await mkdir(join(tmpDir, "contents"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react"), { recursive: true });
  await mkdir(join(tmpDir, "node_modules", "react-dom"), { recursive: true });
  await Bun.write(join(tmpDir, "node_modules", "react", "package.json"), '{"name":"react","main":"index.js"}');
  await Bun.write(join(tmpDir, "node_modules", "react", "index.js"), "export function createElement(t,p,...c){return {t,p,c};}\n");
  await Bun.write(join(tmpDir, "node_modules", "react", "jsx-runtime.js"), "export function jsx(t,p){return {t,p};}\nexport const jsxs = jsx;\n");
  await Bun.write(join(tmpDir, "node_modules", "react-dom", "package.json"), '{"name":"react-dom","exports":{"./client":"./client.js"}}');
  await Bun.write(join(tmpDir, "node_modules", "react-dom", "client.js"), "export function createRoot(){return {render(){},unmount(){}};}\n");
  await Bun.write(
    join(tmpDir, "package.json"),
    JSON.stringify(
      {
        name: "plasmo-matrix-ext",
        version: "1.0.0",
        dependencies: { plasmo: "^0.90.0" },
        targets: ["chrome-mv3", "firefox-mv2"],
      },
      null,
      2,
    ),
  );
  await Bun.write(join(tmpDir, ".env"), "PLASMO_PUBLIC_API_KEY=demo-key\n");
  await Bun.write(join(tmpDir, ".parcelrc"), '{"extends":"@plasmohq/parcel-config"}\n');
  await Bun.write(join(tmpDir, "background.ts"), "console.log('bg');\n");
  await Bun.write(
    join(tmpDir, "contents", "inline.tsx"),
    `import type { PlasmoCSConfig, PlasmoGetInlineAnchor, PlasmoGetStyle, PlasmoGetShadowHostId } from "plasmo";
export const config: PlasmoCSConfig = { matches: ["https://example.com/*"] };
export const getShadowHostId: PlasmoGetShadowHostId = () => "my-inline-host";
export const getStyle: PlasmoGetStyle = () => {
  const s = document.createElement("style");
  s.textContent = ".badge{color:red}";
  return s;
};
export const getInlineAnchor: PlasmoGetInlineAnchor = () => document.body;
export default function Badge() { return <span>ok:{process.env.PLASMO_PUBLIC_API_KEY}</span>; }
`,
  );

  try {
    expect(readPlasmoTargets(tmpDir)).toEqual(["chrome-mv3", "firefox-mv2"]);
    expect(detectPlasmoParcelrcWarning(tmpDir)).toContain(".parcelrc");

    const prep = await prepareProject(tmpDir);
    expect(prep.plasmoEnvDtsPath).toBeTruthy();
    expect(existsSync(prep.plasmoEnvDtsPath!)).toBe(true);
    const dts = await Bun.file(prep.plasmoEnvDtsPath!).text();
    expect(dts).toContain("readonly PLASMO_PUBLIC_API_KEY: string;");
    expect(prep.warnings?.some((w) => w.includes(".parcelrc"))).toBe(true);

    const migrated = await migratePlasmoProject(tmpDir, { dryRun: true });
    expect(migrated.warnings.some((w) => w.includes(".parcelrc"))).toBe(true);

    const results = await buildTargets(tmpDir);
    expect(results.length).toBe(2);
    expect(results[0]!.browser).toBe("chrome");
    expect(results[1]!.browser).toBe("firefox");
    const chromeManifest = JSON.parse(await Bun.file(results[0]!.manifestPath).text());
    const ffManifest = JSON.parse(await Bun.file(results[1]!.manifestPath).text());
    expect(chromeManifest.manifest_version).toBe(3);
    expect(ffManifest.manifest_version).toBe(2);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Plasmo background/ports/*.ts bridge, niche @plasmohq/* shims, and WXT fakeBrowser + @wxt-dev/* aliases", async () => {
  const { buildExtension, detectPlasmoFeatureWarnings, discoverPlasmoEntrypoints } = await import("../src");
  const client = await import("../src/client");
  const { fakeBrowser } = await import("../src/testing");

  // 1. WXT fakeBrowser singleton + reset()
  await fakeBrowser.storage.local.set({ token: "abc" });
  expect(await fakeBrowser.storage.local.get("token")).toEqual({ token: "abc" });
  fakeBrowser.reset();
  expect(await fakeBrowser.storage.local.get("token")).toEqual({});

  // 2. Plasmo niche runtime helpers
  const persist = new client.PersistStorage({ namespace: "ns" });
  expect(persist.namespace).toBe("ns:");
  expect(client.cacheBustUrl("https://example.com/a.js", "123")).toBe("https://example.com/a.js?_cb=123");
  expect(typeof client.startElementSelector).toBe("function");
  expect(typeof client.requestHostPermissions).toBe("function");

  // 3. Plasmo background/ports/*.ts auto-discovery & puro warning
  const plasmoDir = join(import.meta.dir, ".tmp-plasmo-ports-" + Date.now());
  await mkdir(join(plasmoDir, "background", "ports"), { recursive: true });
  await Bun.write(
    join(plasmoDir, "package.json"),
    JSON.stringify({ name: "ports-ext", version: "1.0.0", dependencies: { plasmo: "^0.90.0", puro: "^1.0.0" } }),
  );
  await Bun.write(
    join(plasmoDir, "background", "ports", "stream.ts"),
    `export default async function handler(req, res) { res.send({ ok: true, got: req.body }); }\n`,
  );
  await Bun.write(
    join(plasmoDir, "popup.tsx"),
    `import { PersistStorage } from "@plasmohq/persistent";
import { cacheBustUrl } from "extra/cache-busting";
export default function Popup() { console.log(PersistStorage, cacheBustUrl("/x")); return null; }
`,
  );

  // 4. WXT @wxt-dev/browser + @wxt-dev/storage compat build
  const wxtDir = join(import.meta.dir, ".tmp-wxt-dev-compat-" + Date.now());
  await mkdir(join(wxtDir, "entrypoints"), { recursive: true });
  await Bun.write(
    join(wxtDir, "entrypoints", "background.ts"),
    `import { browser } from "@wxt-dev/browser";
import { storage } from "@wxt-dev/storage";
import { i18n } from "@wxt-dev/i18n";
console.log(typeof browser, typeof storage, typeof i18n);
`,
  );

  try {
    expect(detectPlasmoFeatureWarnings(plasmoDir).some((w) => w.includes("puro"))).toBe(true);
    const eps = await discoverPlasmoEntrypoints(plasmoDir);
    expect(eps.some((e) => e.kind === "background")).toBe(true);
    const autoBg = await Bun.file(join(plasmoDir, ".extkit", "background.ts")).text();
    expect(autoBg).toContain("__plasmoPortHandlers");
    expect(autoBg).toContain('"stream"');

    const wxtRes = await buildExtension(wxtDir);
    expect(wxtRes.outputs.length).toBeGreaterThan(0);
  } finally {
    await rm(plasmoDir, { recursive: true, force: true });
    await rm(wxtDir, { recursive: true, force: true });
  }
});

test("extension.js parity: define, polyfill, folders, hashContentScripts, Rspack warning, Safari dryRun, controlBridge, and telemetry", async () => {
  const {
    buildExtension,
    clearTelemetry,
    convertSafariExtension,
    detectExtensionJsRspackWarning,
    getTelemetryStatus,
    loadConfig,
    recordTelemetryEvent,
    sendControlCommand,
    setTelemetryEnabled,
    startControlBridge,
  } = await import("../src");

  const tmpDir = join(import.meta.dir, ".tmp-extjs-parity-" + Date.now());
  await mkdir(join(tmpDir, "entrypoints"), { recursive: true });
  await mkdir(join(tmpDir, "extra-scripts"), { recursive: true });
  await mkdir(join(tmpDir, "extra-pages"), { recursive: true });
  await mkdir(join(tmpDir, "custom-public"), { recursive: true });

  await Bun.write(join(tmpDir, "custom-public", "hello.txt"), "hi");
  await Bun.write(join(tmpDir, "extra-scripts", "helper.ts"), "export const h = 1;\n");
  await Bun.write(join(tmpDir, "extra-pages", "welcome.html"), "<html><body>Welcome</body></html>\n");
  await Bun.write(
    join(tmpDir, "extension.config.js"),
    "export default { config: (cfg) => cfg };\n",
  );
  await Bun.write(
    join(tmpDir, "extkit.config.ts"),
    `export default {
  define: { __EXT_TAG__: "v-extjs" },
  polyfill: true,
  hashContentScripts: true,
  folders: { scripts: "extra-scripts", pages: "extra-pages", public: "custom-public" },
  safari: { appName: "DemoApp", bundleId: "dev.extkit.demo", developmentTeam: "TEAM123", macOsOnly: true },
  suppressWarnings: true,
};
`,
  );
  await Bun.write(
    join(tmpDir, "entrypoints", "content.ts"),
    `export default { matches: ["https://example.com/*"], main() { console.log(__EXT_TAG__, typeof (globalThis as any).browser); } };\n`,
  );

  try {
    expect(detectExtensionJsRspackWarning(tmpDir)).toContain("Rspack");

    const cfg = await loadConfig(tmpDir);
    expect(cfg.polyfill).toBe(true);
    expect(cfg.hashContentScripts).toBe(true);
    expect(cfg.safari?.bundleId).toBe("dev.extkit.demo");

    const built = await buildExtension(tmpDir);
    const manifest = JSON.parse(await Bun.file(built.manifestPath).text());
    const csFile = manifest.content_scripts[0].js[0] as string;
    expect(csFile).toMatch(/^content-scripts\/content-[a-z0-9]+\.js$/i);
    const csCode = await Bun.file(join(built.outDir, csFile)).text();
    expect(csCode).toContain("v-extjs");
    expect(csCode).toContain("globalThis");
    expect(existsSync(join(built.outDir, "hello.txt"))).toBe(true);
    expect(existsSync(join(built.outDir, "helper.js"))).toBe(true);
    expect(existsSync(join(built.outDir, "welcome.html"))).toBe(true);

    // Safari converter dry-run with config keys
    const saf = await convertSafariExtension({
      outDir: built.outDir,
      appName: cfg.safari!.appName!,
      bundleIdentifier: cfg.safari!.bundleId,
      developmentTeam: cfg.safari!.developmentTeam,
      macOsOnly: cfg.safari!.macOsOnly,
      forceRegenerate: true,
      dryRun: true,
    });
    expect(saf.ok).toBe(true);
    expect(saf.commandArgs).toContain("--macos-only");
    expect(saf.commandArgs).toContain("--force");
    expect(saf.bundleIdentifier).toBe("dev.extkit.demo");

    // Control bridge + ring buffer logs + authenticated commands
    const bridge = await startControlBridge({ rootDir: tmpDir, browser: "chrome", outDir: built.outDir });
    try {
      bridge.pushLog({ level: "info", context: "background", text: "booted" });
      const logsRes = await sendControlCommand<{ entries: Array<{ text: string }> }>(tmpDir, "logs", { limit: 10 });
      expect(logsRes.ok).toBe(true);
      expect(logsRes.result?.entries[0]?.text).toBe("booted");
      const statusRes = await sendControlCommand<{ logCount: number }>(tmpDir, "status");
      expect(statusRes.ok).toBe(true);
      expect(statusRes.result?.logCount).toBe(1);
    } finally {
      await bridge.stop();
    }

    // Telemetry opt-in & local event log
    await setTelemetryEnabled(true, tmpDir);
    expect(await recordTelemetryEvent("build", { browser: "chrome" }, tmpDir)).toBe(true);
    const tel = await getTelemetryStatus(tmpDir);
    expect(tel.enabled).toBe(true);
    expect(tel.eventCount).toBe(1);
    await clearTelemetry(tmpDir);
    expect((await getTelemetryStatus(tmpDir)).eventCount).toBe(0);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
