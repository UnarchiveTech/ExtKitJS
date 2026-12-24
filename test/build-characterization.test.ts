/**
 * Characterization tests for the build pipeline. They pin the observable output of
 * `buildExtension` / `buildTargets` (files written, manifest shape, error messages) so the
 * function can be restructured without changing what users get.
 */
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildExtension, buildTargets } from "../src";
import type { BrowserTarget } from "../src";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

const PAGE_KINDS = ["popup", "options", "sidepanel", "newtab", "devtools", "sandbox", "offscreen"] as const;

async function project(files: Record<string, string>, name = "probe"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-char-"));
  roots.push(root);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ name, version: "1.2.3" }),
    "extkit.config.ts": `import { defineConfig } from "extkitjs";\nexport default defineConfig({ manifest: { name: "Probe", permissions: ["storage"] } });\n`,
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return root;
}

function pages(kinds: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of kinds) {
    out[`entrypoints/${k}/index.html`] = `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`;
    out[`entrypoints/${k}/main.ts`] = `document.title = "${k}";\n`;
  }
  return out;
}

const CONTENT = {
  "entrypoints/content.ts": `import "./content.css";
import { defineContentScript } from "#imports";
export default defineContentScript({ matches: ["https://example.com/*"], main() {} });
`,
  "entrypoints/content.css": `.probe { color: red; }\n`,
};

/** Output file list without hashed shared chunks, whose names are not stable. */
function stable(files: string[]): string[] {
  return files.filter((f) => !f.startsWith("chunks/")).sort();
}
function listFiles(dir: string): string[] {
  return [...new Bun.Glob("**/*").scanSync({ cwd: dir })].map((f) => f.replaceAll("\\", "/"));
}
async function hashTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of listFiles(dir).sort()) {
    out[f] = createHash("sha256").update(new Uint8Array(await Bun.file(join(dir, f)).arrayBuffer())).digest("hex");
  }
  return out;
}

test("every page kind is built, emitted and wired into the Chrome MV3 manifest", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg");\n`,
    ...CONTENT,
    ...pages(PAGE_KINDS),
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const manifest = await Bun.file(result.manifestPath).json();

  expect(stable(listFiles(result.outDir))).toEqual([
    "background.js",
    "content-scripts/content.css",
    "content-scripts/content.js",
    "devtools/index.html",
    "manifest.json",
    "newtab/index.html",
    "offscreen/index.html",
    "options/index.html",
    "popup/index.html",
    "sandbox/index.html",
    "sidepanel/index.html",
  ]);

  expect(manifest).toMatchObject({
    manifest_version: 3,
    name: "Probe",
    version: "1.2.3",
    background: { service_worker: "background.js", type: "module" },
    action: { default_popup: "popup/index.html" },
    options_ui: { page: "options/index.html", open_in_tab: true },
    side_panel: { default_path: "sidepanel/index.html" },
    chrome_url_overrides: { newtab: "newtab/index.html" },
    devtools_page: "devtools/index.html",
    sandbox: { pages: ["sandbox/index.html"] },
    content_scripts: [
      {
        matches: ["https://example.com/*"],
        js: ["content-scripts/content.js"],
        css: ["content-scripts/content.css"],
      },
    ],
  });
  // Features that need a permission get it added automatically.
  expect(manifest.permissions).toEqual(expect.arrayContaining(["storage", "sidePanel", "offscreen"]));
  // Every path the manifest names exists in the output.
  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_ui.page,
    manifest.side_panel.default_path,
    manifest.chrome_url_overrides.newtab,
    manifest.devtools_page,
    ...manifest.sandbox.pages,
    ...manifest.content_scripts[0].js,
    ...manifest.content_scripts[0].css,
  ];
  const present = new Set(listFiles(result.outDir));
  for (const p of referenced) expect(present.has(p), p).toBe(true);
});

test("the same project builds to byte-identical output twice", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg");\n`,
    ...CONTENT,
    ...pages(["popup", "options"]),
  });
  const a = await buildExtension(root, { browser: "chrome", mode: "production" });
  const first = await hashTree(a.outDir);
  const b = await buildExtension(root, { browser: "chrome", mode: "production" });
  expect(await hashTree(b.outDir)).toEqual(first);
});

test("Firefox MV2 emits a classic background script and a browser_action", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg");\n`,
    ...pages(["popup"]),
  });
  const result = await buildExtension(root, { browser: "firefox", manifestVersion: 2 });
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.manifest_version).toBe(2);
  expect(manifest.browser_action).toMatchObject({ default_popup: "popup/index.html" });
  expect(manifest.action).toBeUndefined();
  expect(manifest.background.scripts).toEqual(["background.js"]);
  expect(manifest.background.service_worker).toBeUndefined();
  expect(listFiles(result.outDir)).toContain("background.js");
});

test("each browser target builds into its own output folder", async () => {
  const root = await project({ ...pages(["popup"]) });
  const chrome = await buildExtension(root, { browser: "chrome" });
  const firefox = await buildExtension(root, { browser: "firefox" });
  expect(chrome.outDir).not.toBe(firefox.outDir);
  expect(chrome.outDir).toMatch(/chrome-mv3/);
  expect(firefox.outDir).toMatch(/firefox-mv\d/);
});

test("production builds minify content CSS; development builds keep it readable", async () => {
  const files = {
    ...CONTENT,
    "entrypoints/content.css": `.probe {\n  color: red;\n  margin: 0px 0px;\n}\n\n.other {\n  padding: 0;\n}\n`,
  };
  const prod = await buildExtension(await project(files), { browser: "chrome", mode: "production" });
  const dev = await buildExtension(await project(files), { browser: "chrome", mode: "development" });
  const prodCss = await Bun.file(join(prod.outDir, "content-scripts/content.css")).text();
  const devCss = await Bun.file(join(dev.outDir, "content-scripts/content.css")).text();
  expect(prodCss).toContain(".probe");
  expect(prodCss.length).toBeLessThan(devCss.length);
});

test("a background script with a syntax error fails the build", async () => {
  const root = await project({ "entrypoints/background.ts": `const x = ;\n` });
  await expect(buildExtension(root, { browser: "chrome" })).rejects.toThrow(/Bundle failed/);
});

test("a content script without `matches` is rejected, not widened to all URLs", async () => {
  const root = await project({
    "entrypoints/content.ts": `import { defineContentScript } from "#imports";\nexport default defineContentScript({ main() {} });\n`,
  });
  await expect(buildExtension(root, { browser: "chrome" })).rejects.toThrow(/missing `matches`/);
});

test("buildTargets builds every requested target and rejects malformed specs", async () => {
  const root = await project({ "entrypoints/background.ts": `console.log("bg");\n`, ...pages(["popup"]) });
  const results = await buildTargets(root, { mode: "production", targets: ["chrome-mv3", "firefox-mv2"] });
  const versions = await Promise.all(results.map(async (r) => (await Bun.file(r.manifestPath).json()).manifest_version));
  expect(results.map((r) => r.browser as BrowserTarget)).toEqual(["chrome", "firefox"]);
  expect(versions).toEqual([3, 2]);
  expect(new Set(results.map((r) => r.outDir)).size).toBe(2);
  await expect(buildTargets(root, { targets: ["chrome-mv3", "not-a-target"] })).rejects.toThrow(/Invalid target "not-a-target"/);
});

test("with no explicit targets buildTargets does a single default build", async () => {
  const root = await project({ ...pages(["popup"]) });
  const results = await buildTargets(root);
  expect(results).toHaveLength(1);
  expect(results[0]!.entrypoints.map((e) => e.kind)).toEqual(["popup"]);
});

test("dev builds append the reload client and the authenticated control client to the background", async () => {
  const root = await project({ "entrypoints/background.ts": `console.log("bg");\n`, ...pages(["popup"]) });
  const prod = await buildExtension(root, { browser: "chrome", mode: "production" });
  const prodJs = await Bun.file(join(prod.outDir, "background.js")).text();
  expect(prodJs).not.toContain("extkit dev reloader");
  expect(prodJs).not.toContain("__extkit_reload");
  expect(listFiles(prod.outDir)).not.toContain("extkit-reload.js");

  const dev = await buildExtension(root, {
    browser: "chrome",
    devReloadPort: 45678,
    devControlUrl: "ws://127.0.0.1:45679/ws",
    devControlToken: "secret-token-value",
  });
  const devJs = await Bun.file(join(dev.outDir, "background.js")).text();
  expect(devJs).toContain("extkit dev reloader");
  expect(devJs).toContain("45678");
  expect(devJs).toContain("ws://127.0.0.1:45679/ws");
  // The token is sent as the first frame by the injected client, never put in the URL.
  expect(devJs).toContain("secret-token-value");
  expect(devJs).not.toContain("ws://127.0.0.1:45679/ws?token");
  expect(listFiles(dev.outDir)).toContain("extkit-reload.js");
});

test("rebuilding removes output for entrypoints that were deleted", async () => {
  const root = await project({ ...pages(["popup", "options"]) });
  const first = await buildExtension(root, { browser: "chrome" });
  expect(listFiles(first.outDir)).toContain("options/index.html");
  await rm(join(root, "entrypoints", "options"), { recursive: true, force: true });
  const second = await buildExtension(root, { browser: "chrome" });
  expect(second.outDir).toBe(first.outDir);
  expect(listFiles(second.outDir)).not.toContain("options/index.html");
  const manifest = await Bun.file(second.manifestPath).json();
  expect(manifest.options_ui).toBeUndefined();
  expect(manifest.action.default_popup).toBe("popup/index.html");
});

test("a failed rebuild leaves the previous good output in place", async () => {
  const root = await project({ "entrypoints/background.ts": `console.log("v1");\n`, ...pages(["popup"]) });
  const good = await buildExtension(root, { browser: "chrome" });
  const before = await hashTree(good.outDir);
  await writeFile(join(root, "entrypoints", "background.ts"), `const broken = ;\n`);
  await expect(buildExtension(root, { browser: "chrome" })).rejects.toThrow();
  expect(await hashTree(good.outDir)).toEqual(before);
});

test("assertSafeOutDir refuses the project, its source and any ancestor", async () => {
  const { assertSafeOutDir } = await import("../src/build");
  const root = await project({});
  expect(() => assertSafeOutDir(root, root)).toThrow(/protected directory/);
  expect(() => assertSafeOutDir(join(root, ".."), root)).toThrow(/ancestor directory/);
  expect(() => assertSafeOutDir("/", root)).toThrow(/protected directory/);
  expect(() => assertSafeOutDir(join(root, "dist", "chrome-mv3"), root)).not.toThrow();
});

test("concurrent builds of one project do not corrupt each other's output", async () => {
  const root = await project({ "entrypoints/background.ts": `console.log("bg");\n`, ...pages(["popup"]) });
  const [a, b] = await Promise.all([
    buildExtension(root, { browser: "chrome" }),
    buildExtension(root, { browser: "chrome" }),
  ]);
  expect(a.outDir).toBe(b.outDir);
  const manifest = await Bun.file(a.manifestPath).json();
  const present = new Set(listFiles(a.outDir));
  expect(present.has(manifest.background.service_worker)).toBe(true);
  expect(present.has(manifest.action.default_popup)).toBe(true);
});

test("import.meta.env and NODE_ENV reflect the build mode, and dev reload forces development", async () => {
  const files = {
    "entrypoints/background.ts": `console.log("MODE=" + import.meta.env.MODE, "DEV=" + import.meta.env.DEV, "NODE=" + process.env.NODE_ENV);\n`,
  };
  const prod = await buildExtension(await project(files), { browser: "chrome", mode: "production" });
  const prodJs = await Bun.file(join(prod.outDir, "background.js")).text();
  expect(prodJs).toContain("production");
  expect(prodJs).not.toContain("development");

  const dev = await buildExtension(await project(files), { browser: "chrome", mode: "production", devReloadPort: 45680 });
  const devJs = await Bun.file(join(dev.outDir, "background.js")).text();
  // `mode: production` is overridden: a dev-server build is always a development build.
  expect(devJs.split("extkit dev reloader")[0]).toContain("development");
  expect(devJs.split("extkit dev reloader")[0]).not.toContain('"production"');
});
