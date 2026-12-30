import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  buildExtension,
  auditExtension,
  defineAgentTool,
  createExtensionTestContext,
  prepareProject,
  storage,
  browser,
  findBrowserExecutable,
  runBrowserFixture,
  createFailureReport,
  loadConfig,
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

test("builds Firefox MV3 with background.scripts and gecko settings", async () => {
  const result = await buildExtension(FIXTURE_DIR, { browser: "firefox", manifestVersion: 3 });
  const manifest = await Bun.file(result.manifestPath).json();

  expect(manifest.background).toEqual({
    scripts: ["background.js"],
  });
  expect(manifest.browser_specific_settings?.gecko?.id).toContain("@extkit.local");
  expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe("128.0");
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

test("detects local browser executable for live extension loading", () => {
  const chromeExe = findBrowserExecutable("chrome");
  const firefoxExe = findBrowserExecutable("firefox");
  expect(chromeExe === undefined || existsSync(chromeExe)).toBe(true);
  expect(firefoxExe === undefined || existsSync(firefoxExe)).toBe(true);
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
    expect(await new Response(helpProc.stdout).text()).toContain("--analyze");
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
          return [{ result: String(opts.target.tabId) }];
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
    expect(res).toEqual([{ result: "7" }]);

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

test("High-priority: MAIN-world ESM rejection, WAR normalization, and background/UI collision detection", async () => {
  const { discoverEntrypoints } = await import("../src/build/entrypoints");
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

test("cli-ui interactive init wizard selects template, directory, and nativeHost", async () => {
  const { runInitWizard } = await import("../src/cli/ui");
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
  } = await import("../src/cli/ui");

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

test("browser-api wraps MV2 chrome callbacks into Promises and preserves lastError", async () => {
  const { browser } = await import("../src/runtime/browser-api");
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

test("a config that declares `action: {}` gets a toolbar button even without a popup", async () => {
  const dir = join(import.meta.dir, ".tmp-action-no-popup");
  await rm(dir, { recursive: true, force: true });
  try {
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default defineBackground(() => {});\n");
    await Bun.write(join(dir, "extkit.config.ts"), "export default { manifest: { name: 'a', version: '1.0.0', action: {} } };\n");
    const result = await buildExtension(dir);
    const manifest = await Bun.file(result.manifestPath).json();
    expect(manifest.action).toEqual({});
    expect(manifest.action.default_popup).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a package that exports its Svelte components only under the `svelte` condition resolves in a Svelte project", async () => {
  const dir = join(import.meta.dir, ".tmp-svelte-condition");
  await rm(dir, { recursive: true, force: true });
  try {
    await Bun.write(join(dir, "node_modules", "svelte", "package.json"), JSON.stringify({ name: "svelte", version: "5.0.0" }));
    await Bun.write(
      join(dir, "node_modules", "svelte-only-lib", "package.json"),
      JSON.stringify({ name: "svelte-only-lib", version: "1.0.0", type: "module", exports: { ".": { svelte: "./index.js" } } }),
    );
    await Bun.write(join(dir, "node_modules", "svelte-only-lib", "index.js"), "export const hello = 'from-svelte-condition';\n");
    await Bun.write(join(dir, "entrypoints", "popup", "index.html"), '<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>\n');
    await Bun.write(join(dir, "entrypoints", "popup", "main.ts"), "import { hello } from 'svelte-only-lib';\ndocument.title = hello;\n");
    await Bun.write(join(dir, "extkit.config.ts"), "export default { manifest: { name: 'a', version: '1.0.0' } };\n");
    const result = await buildExtension(dir);
    const files = [...new Bun.Glob("**/*.js").scanSync(result.outDir)].map((f) => join(result.outDir, f));
    const text = (await Promise.all(files.map((f) => Bun.file(f).text()))).join("\n");
    expect(text).toContain("from-svelte-condition");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
