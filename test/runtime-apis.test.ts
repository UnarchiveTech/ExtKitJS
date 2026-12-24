import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  buildExtension,
  defineAgentTool,
  splitShadowRootCss,
  createExtensionTestContext,
  createRpcPlugin,
  prepareProject,
  storage,
  browser,
  i18n,
  unregisterAgentTool,
  provideAgentContext,
  clearAgentContext,
  initProject,
  inspectAgentTools,
  solidPlugin,
  unocssPlugin,
  defineAppConfig,
  useAppConfig,
} from "../src";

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

    const { createFakeBrowserApi } = await import("../src/testing/fake-browser");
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

test("Low-priority: registerRuntimeContentScript updates existing ID, content wasm hits wasm budget, and locale escapes quotes", async () => {
  const { registerRuntimeContentScript } = await import("../src/runtime/runtime");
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

test("initProject workflow template scaffolds typed RPC background, popup, content script, and validate script", async () => {
  const tmpDir = join(import.meta.dir, ".tmp-init-workflow-" + Date.now());
  try {
    await initProject(tmpDir, "workflow");
    const pkgJson = await Bun.file(join(tmpDir, "package.json")).json();
    expect(pkgJson.scripts.validate).toBe("extkit build && extkit audit");
    const bg = await Bun.file(join(tmpDir, "entrypoints", "background.ts")).text();
    const popup = await Bun.file(join(tmpDir, "entrypoints", "popup", "main.ts")).text();
    const content = await Bun.file(join(tmpDir, "entrypoints", "content.ts")).text();
    expect(bg).toContain("registerRpcService(\"workflow\"");
    expect(popup).toContain("createRpcClient(\"workflow\") as WorkflowService");
    expect(content).toContain("defineContentScript");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
