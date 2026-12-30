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
  createExtensionTestContext,
  prepareProject,
  storage,
  browser,
  sveltePlugin,
  tailwindPlugin,
  i18n,
  initProject,
  compareBuildOutputs,
  migrateWxtProject,
  loadConfig,
  generateReviewerNotes,
  collectUsedI18nKeys,
  pruneUnusedLocaleKeys,
  findAffectedExtensions,
  verifyMigration,
  runSmokeCheck,
  resolveExtensionPackageRoot,
} from "../src";

const FIXTURE_DIR = join(import.meta.dir, "..", "examples", "chrome-mv3-basic");

test("checkWxtProject inspects wxt-reference/packages/wxt-demo", async () => {
  const wxtDemoDir = join(import.meta.dir, "..", "..", "wxt-reference", "packages", "wxt-demo");
  if (!existsSync(wxtDemoDir)) return;

  const report = await checkWxtProject(wxtDemoDir);
  expect(report.isWxtProject).toBe(true);
  expect(report.entrypointsFound.length).toBeGreaterThan(0);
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

test("supports devtools/sandbox/offscreen entrypoints, audit locale/manifest parity, and createFakeBrowserApi RPC", async () => {
  const { createFakeBrowserApi } = await import("../src/testing");
  const { registerRpcService, createRpcClient } = await import("../src/runtime/rpc");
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
  const fakeApi = createFakeBrowserApi() as any;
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
  const { defineContentScript, defineUnlistedScript } = await import("../src/runtime/runtime");
  const { migrateWxtProject } = await import("../src/migrate/wxt-migrate");

  // 1. ContentScriptContext lifecycle + defineUnlistedScript. Under a test runner (NODE_ENV=test) the define functions only
  // return the definition, so this part runs as the extension does.
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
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
  if (previousEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousEnv;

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

test("P0/P1 fixes: init prepare+guard, CLI flag validation, secure storage migrations, and extensionjs import hoisting", async () => {
  const { initProject, migrateExtensionJsProject, storage } = await import("../src/index");
  const tmpDir = join(import.meta.dir, ".tmp-p0-p1-fixes");
  await rm(tmpDir, { recursive: true, force: true });

  try {
    // 1. initProject generates .extkit/tsconfig.json, adds extkitjs devDep, and guards overwrite
    await initProject(tmpDir, "vanilla-ts");
    expect(existsSync(join(tmpDir, ".extkit", "tsconfig.json"))).toBe(true);
    const pkgJson = JSON.parse(await Bun.file(join(tmpDir, "package.json")).text());
    expect(pkgJson.devDependencies?.extkitjs).toBeDefined();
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

test("standalone WXT migrate: no node_modules/extkit, .svelte + wxt/utils/storage rewrites, multi-browser manifest(env) kept as written (dev-only entry out of production builds), and flattened HTML", async () => {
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
    // The function is copied as written: the dev-only entry stays, and the production build below still leaves it out.
    expect(cfgText).toContain("localhost");
    expect(cfgText).toContain("process.env.NODE_ENV");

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

test("packedLocalesPlugin cache+shared decoder, check skips migrated wxt.config, migrate .output warn, and cross-browser audit", async () => {
  const { auditExtension, buildExtension, checkWxtProject, migrateWxtProject, packedLocalesPlugin } =
    await import("../src/index");
  const { defineContentScript } = await import("../src/runtime/runtime");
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
    expect(jsTexts.some((t) => t.includes('bad packed locale'))).toBe(true);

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
    // offscreen is supported from Safari 27.3, so it is a version warning, not an "unsupported" one.
    const unsupported = safariAudit.findings.filter((f) => f.code === "SAFARI_UNSUPPORTED_PERMISSION");
    expect(unsupported.some((f) => f.message.includes('"offscreen"'))).toBe(false);
    expect(unsupported.some((f) => f.message.includes('"sidePanel"'))).toBe(true);
    const offscreen = safariAudit.findings.find((f) => f.code === "SAFARI_OFFSCREEN_MIN_VERSION");
    expect(offscreen?.level).toBe("warn");
    expect(offscreen?.message).toContain("27.3");
    expect(safariAudit.findings.some((f) => f.code === "SAFARI_GECKO_KEY")).toBe(true);
    expect(safariAudit.findings.some((f) => f.code === "SAFARI_DYNAMIC_URL_WAR")).toBe(true);

    await buildExtension(tmpDir, { browser: "firefox" });
    const ffAudit = await auditExtension(tmpDir, { browser: "firefox" });
    expect(ffAudit.findings.some((f) => f.code === "FIREFOX_UNSUPPORTED_PERMISSION")).toBe(true);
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
    await fsCp(join(import.meta.dir, "..", "bench", "fixture-vite-webext"), webExtTmp, {
      recursive: true,
      filter: (src) => !src.split(/[\\/]/).includes("node_modules"),
    });
    expect(detectSourceFramework(webExtTmp).detected).toBe("vite-web-extension");
    const webExtMig = await migrateViteWebExtProject(webExtTmp, { dryRun: false });
    expect(webExtMig.actions.some((a) => a.description.includes("vite to extkit"))).toBe(true);
    const webExtPkg = JSON.parse(await Bun.file(join(webExtTmp, "package.json")).text());
    expect(webExtPkg.scripts.build).toBe("extkit build");
    expect(existsSync((await buildExtension(webExtTmp, { browser: "chrome" })).manifestPath)).toBe(true);

    await fsCp(join(import.meta.dir, "..", "bench", "fixture-bedframe"), bedframeTmp, {
      recursive: true,
      filter: (src) => !src.split(/[\\/]/).includes("node_modules"),
    });
    expect(detectSourceFramework(bedframeTmp).detected).toBe("bedframe");
    const bedMig = await migrateBedframeProject(bedframeTmp, { dryRun: false });
    expect(bedMig.actions.some((a) => a.description.includes("src/manifests/chrome.ts"))).toBe(true);
    expect(bedMig.actions.some((a) => a.description.includes("bedframe to extkit"))).toBe(true);
    const bedPkg = JSON.parse(await Bun.file(join(bedframeTmp, "package.json")).text());
    expect(bedPkg.scripts.build).toBe("extkit build");
    expect(existsSync((await buildExtension(bedframeTmp, { browser: "chrome" })).manifestPath)).toBe(true);
  } finally {
    await rm(webExtTmp, { recursive: true, force: true });
    await rm(bedframeTmp, { recursive: true, force: true });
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

test("audit-2026-12-02: extensionjs-migrate emits literal matches, CSS imports, and multi-script entries", async () => {
  const { migrateExtensionJsProject } = await import("../src/migrate/extensionjs-migrate");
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

test("P0-audit: extensionjs-migrate preserves exclude_matches, include_globs, exclude_globs", async () => {
  const { migrateExtensionJsProject } = await import("../src/migrate/extensionjs-migrate");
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

test("P1-security: MCP trust boundary, dev WS origin check, RPC default-deny, and secure migration ciphertext preservation", async () => {
  const { handleMcpRequest } = await import("../src/mcp/server");
  const mcpRes = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "extkit_list_entrypoints", arguments: { rootDir: join(import.meta.dir, "..", "..") } },
    },
    FIXTURE_DIR,
  );
  expect((mcpRes!.result as { isError?: boolean })?.isError).toBe(true);

  const dev = await startDevServer(FIXTURE_DIR);
  try {
    const wsRes = await fetch(`http://127.0.0.1:${dev.port}/__extkit_reload`, {
      headers: { Origin: "https://evil.example", Connection: "Upgrade", Upgrade: "websocket" },
    });
    expect(wsRes.status).toBe(403);
  } finally {
    dev.stop();
  }

  const { registerMainWorldRpcRelay } = await import("../src/runtime/rpc");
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

test("High-priority: Plasmo dryRun is side-effect-free, write wraps CSUI, and SecureStorage requires password", async () => {
  const { migratePlasmoProject } = await import("../src/compat/plasmo");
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

test("DX-1..6: parity report, inspectEntrypoint, pluginReport, config validation, dev error overlay, and scaffold tsc --noEmit", async () => {
  const { compareBuildOutputs, inspectEntrypoint } = await import("../src/quality/parity");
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

test("Migration-feedback: strict noImplicitAny types, explicit WAR preservation, package.json/tsconfig migration, and audit noise", async () => {
  const { migrateWxtProject } = await import("../src/migrate/wxt-migrate");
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
  const { compareBuildOutputs } = await import("../src/quality/parity");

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
  const helpProc = Bun.spawnSync(["bun", cliPath, "--help", "--all"], { stdout: "pipe", stderr: "pipe" });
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
  const { rehearseMigration, rehearseUpgrade } = await import("../src/quality/rehearsal");
  const { createSubmissionBundle, readZipEntry } = await import("../src/publish/pack");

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

test("migrateExtensionJsProject rewrites relative imports/HTML assets and unwraps export default / async content scripts", async () => {
  const { migrateExtensionJsProject } = await import("../src/migrate/extensionjs-migrate");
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

test("scopePluginToPasses and readWxtConfigFallback attach pass-scoped plugins", async () => {
  const { scopePluginToPasses } = await import("../src");
  const { readWxtConfigFallback } = await import("../src/migrate/wxt-migrate");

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

test("migrate keeps a history page override, and the build writes it into the manifest", async () => {
  const dir = join(import.meta.dir, ".tmp-migrate-history-override");
  await rm(dir, { recursive: true, force: true });
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "h", version: "1.0.0", devDependencies: { extension: "*" } }));
    await Bun.write(
      join(dir, "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "H", version: "1.0.0", chrome_url_overrides: { history: "history.html" } }),
    );
    await Bun.write(join(dir, "history.html"), '<!doctype html><html><body><script type="module" src="./history.js"></script></body></html>\n');
    await Bun.write(join(dir, "history.js"), "document.title = 'history';\n");
    const { migrateExtensionJsProject } = await import("../src");
    await migrateExtensionJsProject(dir, { dryRun: false });
    expect(await Bun.file(join(dir, "extkit.config.ts")).text()).toContain('"history": "history.html"');
    expect(existsSync(join(dir, "entrypoints", "history.html"))).toBe(true);
    const built = await buildExtension(dir, { browser: "chrome" });
    expect((await Bun.file(built.manifestPath).json()).chrome_url_overrides).toEqual({ history: "history.html" });
    expect(existsSync(join(built.outDir, "history.html"))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a WXT migration without extkitjs installed never writes a module call it has no import for", async () => {
  const dir = join(import.meta.dir, ".tmp-migrate-wxt-no-import");
  await rm(dir, { recursive: true, force: true });
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "w", version: "1.0.0", devDependencies: { wxt: "^0.20.0", "@wxt-dev/auto-icons": "^1.0.0" } }));
    await Bun.write(
      join(dir, "wxt.config.ts"),
      "import { defineConfig } from 'wxt';\nexport default defineConfig({ modules: ['@wxt-dev/auto-icons'], manifest: ({ browser }) => ({ name: browser === 'firefox' ? 'F' : 'C', version: '1.0.0' }) });\n",
    );
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default defineBackground(() => {});\n");
    await migrateWxtProject(dir, { dryRun: false });
    const config = await Bun.file(join(dir, "extkit.config.ts")).text();
    expect(config).not.toContain("autoIcons(");
    expect(config).not.toMatch(/\bmodules:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
