import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  buildExtension,
  auditExtension,
  defineAgentTool,
  splitShadowRootCss,
  createExtensionTestContext,
  prepareProject,
  storage,
  browser,
  initProject,
  explainManifestPermissions,
  compareBuildOutputs,
} from "../src";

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

test("regression Round 3: collision error, nested entrypoints, dynamic matches error, Firefox RPC, IIFE import.meta, sandbox CSP, init files", async () => {
  const { discoverEntrypoints } = await import("../src/build/entrypoints");
  const { createRpcClient } = await import("../src/runtime/rpc");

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
    `function getMatches() { return ["https://only.example/*"]; }\nexport default defineContentScript({ matches: getMatches(), main() {} });\n`,
  );
  try {
    await expect(discoverEntrypoints(join(dynDir, "entrypoints"))).rejects.toThrow(/non-literal.*Write the array inline/is);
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
  const { defineAgentTool, getAgentTools, executeAgentTool } = await import("../src/runtime/webmcp");
  const { splitShadowRootCss } = await import("../src/runtime/css");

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
    const csEntry = (extCtx.manifest as any).content_scripts[0];
    expect(csEntry.css).toBeUndefined();

    const warResources = ((extCtx.manifest as any).web_accessible_resources ?? []).flatMap(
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

test("audit-2026-12-02: discoverEntrypoints recognizes background/index.mjs", async () => {
  const { discoverEntrypoints } = await import("../src/build/entrypoints");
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
  const { createAnsi } = await import("../src/cli/ui");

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
    expect((prep.autoImportFiles ?? []).some((f) => f.endsWith("custom-utils/helper.ts"))).toBe(true);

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
