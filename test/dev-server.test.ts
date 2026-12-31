import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildExtension,
  startDevServer,
  zipDirectory,
  auditExtension,
  storage,
  browser,
  initProject,
  loadConfig,
} from "../src";

const FIXTURE_DIR = join(import.meta.dir, "..", "examples", "chrome-mv3-basic");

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

test("extkit dev serves popup.html over HTTP with external CSP-safe extkit-reload.js", async () => {
  const dev = await startDevServer(FIXTURE_DIR);
  try {
    const res = await fetch(`http://127.0.0.1:${dev.port}/popup.html`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<script src="/extkit-reload.js"></script>`);
    expect(existsSync(join(dev.outDir, "extkit-reload.js"))).toBe(true);
  } finally {
    dev.stop();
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

test("regression: zipDirectory blocks key.pem/.env, excludes .map/.extkit, and dev returns 404 for missing paths", async () => {
  const { zipDirectory } = await import("../src/publish/pack");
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

test("supports vue-ts/svelte-ts/solid-ts init templates, targeted dev reload, and host_permissions hint", async () => {
  const { initProject } = await import("../src/project/init");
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
    // Chrome only lets the worker find and inject into a content script's tabs on sites the extension may access.
    expect(manifest.host_permissions).toContain("https://example.com/*");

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

test("audit-2026-12-02: dev server blocks path traversal and pack XML escapes attributes", async () => {
  const { generateUpdateManifest } = await import("../src/publish/pack");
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

test("Low-priority: nested popup/index.html resolves at dev / and E2E resolveExtensionPageUrl", async () => {
  const { resolveExtensionPageUrl } = await import("../src/testing/runner");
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

test("New-bugs-P0/P1: dev burst changedFiles + stage ignore, budget-fail preserves dist, and sync RPC throw reply", async () => {
  const { shouldIgnoreDevFile } = await import("../src/dev");
  const { registerRpcService } = await import("../src/runtime/rpc");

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

test("the watcher ignores the build folder itself, which Windows reports when anything inside it changes", async () => {
  const { shouldIgnoreDevFile } = await import("../src/dev");
  for (const name of ["dist", ".extkit", "node_modules", ".git", "dist\\chrome-mv3", ".extkit\\profile-chrome\\Default"]) {
    expect(shouldIgnoreDevFile(name), name).toBe(true);
  }
  // Source folders with similar names are still watched.
  for (const name of ["distance.ts", "entrypoints", "src\\dist-helper.ts", "my.extkit.ts"]) {
    expect(shouldIgnoreDevFile(name), name).toBe(false);
  }
});

test("a Firefox page address uses the ID Firefox gave, and says so when it has none", async () => {
  const { resolveExtensionPageUrl } = await import("../src/testing/runner");
  expect(resolveExtensionPageUrl("popup", "firefox", "a@b", undefined, undefined, "1111-2222")).toBe("moz-extension://1111-2222/popup.html");
  expect(() => resolveExtensionPageUrl("popup", "firefox", "a@b")).toThrow(/Firefox internal UUID/);
});

test("the preview server refuses a file that a link inside the build folder points out of the folder to", async () => {
  const { isInsideFolder } = await import("../src/dev/index");
  const root = await mkdtemp(join(tmpdir(), "extkit-symlink-"));
  try {
    await mkdir(join(root, "dist"), { recursive: true });
    await Bun.write(join(root, "secret.txt"), "outside");
    await Bun.write(join(root, "dist", "ok.txt"), "inside");
    await symlink(join(root, "secret.txt"), join(root, "dist", "leak.txt"));
    await symlink(join(root, "dist"), join(root, "dist-link"));
    expect(isInsideFolder(join(root, "dist"), join(root, "dist", "ok.txt"))).toBe(true);
    expect(isInsideFolder(join(root, "dist"), join(root, "dist", "leak.txt"))).toBe(false);
    // A folder reached through a link is judged by where it really is.
    expect(isInsideFolder(join(root, "dist-link"), join(root, "dist", "ok.txt"))).toBe(true);
    expect(isInsideFolder(join(root, "dist"), join(root, "dist", "missing.txt"))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
