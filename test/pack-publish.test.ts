import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  buildExtension,
  zipDirectory,
  auditExtension,
  createExtensionTestContext,
  publishExtension,
  prepareProject,
  storage,
  browser,
  initProject,
  resolveVendorManifestKeys,
  saveProjectDefaults,
  loadConfig,
  findCaseMismatchImports,
  getPackFileExtension,
  formatPackFilename,
} from "../src";

const FIXTURE_DIR = join(import.meta.dir, "..", "examples", "chrome-mv3-basic");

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

test("browser auto-load supports Chrome CDP Extensions.loadUnpacked and Firefox WebDriver BiDi install", async () => {
  const { loadUnpackedViaCdp, installFirefoxViaBiDi } = await import("../src/browsers/browser");

  // Mock Chrome CDP endpoint (/json/version + WebSocket)
  const cdpServer: any = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req: Request, srv: any) {
      const url = new URL(req.url);
      if (url.pathname === "/json/version") {
        return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${cdpServer.port}/devtools/browser/1` });
      }
      if (srv.upgrade(req)) return;
      return new Response("not found", { status: 404 });
    },
    websocket: {
      message(ws: any, msg: any) {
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

test("ship readiness: page shorthand URLs, HOST_PERMISSION_ESCALATION, pack escalation gate, and <=3 runtime deps", async () => {
  const { resolveExtensionPageUrl } = await import("../src/testing/runner");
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
    // On a Mac with Xcode the real converter would run (seconds), so only dry-run there; other hosts never spawn it.
    const ready = await convertSafariExtension({
      outDir: tmpDir,
      appName: "TestExt",
      projectLocation: join(tmpDir, "xcode"),
      dryRun: process.platform === "darwin",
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
  const { defineContentScript } = await import("../src/runtime/runtime");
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
      jsOutputs.map((f) => Bun.file(f).text().then((t) => t.includes('bad packed locale'))),
    );
    expect(hasDecompression.some(Boolean)).toBe(true);

    const browserApiDts = await Bun.file(join(import.meta.dir, "..", "dist", "runtime", "browser-api.d.ts")).text();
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

    // A classic IIFE content script gets the packed locale too: the decoder is synchronous, so there is no top-level await.
    const csJs = await Bun.file(join(chromeRes.outDir, "content-scripts", "content.js")).text();
    expect(csJs).toContain("bad packed locale");
    expect(csJs).not.toContain("IIFE safe locale entry");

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

test("P0-audit: auditExtension({ archivePath }) inspects zip manifest and baselines scope by target/channel", async () => {
  const { readZipEntry } = await import("../src/publish/pack");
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

test("Low-priority-2: ContentScriptContext addEventListener composes external AbortSignal and zip extraction matches exact bytes", async () => {
  const { createContentScriptContext } = await import("../src/runtime/runtime");
  const { readZipEntry } = await import("../src/publish/pack");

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
    // The packed locale is a chunk of its own that imports the shared decoder: the chunk to find is the one that
    // evaluates to the locale.
    let found = false;
    for (const c of jsChunks) {
      const text = await Bun.file(c).text();
      if (text.includes("bad packed locale")) continue; // the decoder itself
      const mod = await import(`${c}?t=${Date.now()}`).catch(() => undefined);
      if (mod?.default?.key_0 === bigLocale.key_0) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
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
  expect((resolvedChrome as any).key).toBe("blink-key");
  expect((resolvedChrome as Record<string, unknown>).__firefox__key).toBeUndefined();
  expect((resolvedChrome.nested as Record<string, unknown>).flag).toBe(true);

  const resolvedOpera = resolveVendorManifestKeys({ "__chrome|opera__author": "A" }, "opera");
  expect((resolvedOpera as any).author).toBe("A");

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

test("device parsers and discoverDevices handle ADB, HDC, and Xcode simctl", async () => {
  const {
    parseAdbDevicesOutput,
    parseHdcTargetsOutput,
    parseSimctlDevicesOutput,
    discoverDevices,
    formatDevicesReport,
  } = await import("../src");
  const { createAnsi } = await import("../src/cli/ui");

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

test("installOnDevice handles adb (firefox-android), xcrun (safari), and hdc (huawei-desktop)", async () => {
  const { installOnDevice, formatDeviceInstallResult, defaultAdapterRegistry } = await import("../src");
  const { createAnsi } = await import("../src/cli/ui");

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
