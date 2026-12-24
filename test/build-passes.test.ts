/**
 * Pins the behaviour of the individual build passes (content batching, workers and scripts,
 * DNR rulesets, MV2 background, incremental pass cache) ahead of splitting `buildExtension`.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { auditExtension, buildExtension } from "../src";
import type { BuildSessionCache } from "../src/build";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-pass-"));
  roots.push(root);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ name: "passes", version: "1.0.0" }),
    "extkit.config.ts": `import { defineConfig } from "extkitjs";\nexport default defineConfig({ manifest: { name: "Passes" } });\n`,
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return root;
}

const listFiles = (dir: string) =>
  [...new Bun.Glob("**/*").scanSync({ cwd: dir })].map((f) => f.replaceAll("\\", "/")).sort();

const content = (name: string, matches: string, extra = "") => ({
  [`entrypoints/${name}.content.ts`]: `import { defineContentScript } from "#imports";
export default defineContentScript({ matches: ["${matches}"], main() { console.log("${name}"${extra}); } });
`,
});

test("several content scripts each get their own file and manifest entry", async () => {
  const root = await project({
    ...content("alpha", "https://a.example/*"),
    ...content("beta", "https://b.example/*"),
    ...content("gamma", "https://c.example/*"),
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const manifest = await Bun.file(result.manifestPath).json();
  const files = new Set(listFiles(result.outDir));
  // Three independent classic scripts are compiled in one batched pass, not three.
  expect(Object.keys(result.stageTimings?.passes ?? {})).toContain("content-batch(3)");

  const byMatch = new Map<string, string[]>(
    manifest.content_scripts.map((c: { matches: string[]; js: string[] }) => [c.matches[0], c.js]),
  );
  expect([...byMatch.keys()].sort()).toEqual(["https://a.example/*", "https://b.example/*", "https://c.example/*"]);
  const jsFiles = [...byMatch.values()].flat();
  expect(new Set(jsFiles).size).toBe(3);
  for (const js of jsFiles) expect(files.has(js), js).toBe(true);
  for (const name of ["alpha", "beta", "gamma"]) {
    const text = await Bun.file(join(result.outDir, byMatch.get(`https://${{ alpha: "a", beta: "b", gamma: "c" }[name]}.example/*`)![0]!)).text();
    expect(text).toContain(name);
  }
});

test("a MAIN-world or ESM content script is built apart from the classic ones", async () => {
  const root = await project({
    ...content("classic", "https://a.example/*"),
    "entrypoints/page.content.ts": `import { defineContentScript } from "#imports";
export default defineContentScript({ matches: ["https://b.example/*"], world: "MAIN", main() { console.log("page-world"); } });
`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const manifest = await Bun.file(result.manifestPath).json();
  const main = manifest.content_scripts.find((c: { world?: string }) => c.world === "MAIN");
  const isolated = manifest.content_scripts.find((c: { world?: string }) => !c.world);
  expect(main?.matches).toEqual(["https://b.example/*"]);
  expect(isolated?.matches).toEqual(["https://a.example/*"]);
  expect(main.js).not.toEqual(isolated.js);
});

test("typed DNR rulesets are compiled to JSON and registered in the manifest", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg");\n`,
    "entrypoints/ads.dnr.ts": `export default [{ id: 1, priority: 1, action: { type: "block" }, condition: { urlFilter: "||ads.example", resourceTypes: ["script"] } }];\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const rules = await Bun.file(join(result.outDir, "rules", "ads.json")).json();
  expect(rules).toEqual([
    { id: 1, priority: 1, action: { type: "block" }, condition: { urlFilter: "||ads.example", resourceTypes: ["script"] } },
  ]);
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.declarative_net_request.rule_resources).toEqual([
    { id: "ads", enabled: true, path: "rules/ads.json" },
  ]);
  expect(manifest.permissions).toContain("declarativeNetRequest");
});

test("?worker imports are bundled into workers/ and resolve to a URL", async () => {
  const root = await project({
    "entrypoints/background.ts": `import W from "./job.ts?worker";\nconsole.log(typeof W);\n`,
    "entrypoints/job.ts": `self.onmessage = () => postMessage("done");\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const files = listFiles(result.outDir);
  expect(files.some((f) => f.startsWith("workers/") && f.endsWith(".js"))).toBe(true);
});

test("?script imports are bundled into content-scripts/ for programmatic injection", async () => {
  const root = await project({
    "entrypoints/background.ts": `import url from "./inject.ts?script";\nconsole.log(url);\n`,
    "entrypoints/inject.ts": `document.title = "injected";\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const files = listFiles(result.outDir);
  expect(files.some((f) => f.startsWith("content-scripts/") && f.endsWith(".js"))).toBe(true);
});

test("MV2 builds the background as a classic script without top-level await support", async () => {
  const root = await project({ "entrypoints/background.ts": `console.log("bg");\n` });
  const result = await buildExtension(root, { browser: "chrome", manifestVersion: 2 });
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.manifest_version).toBe(2);
  expect(manifest.background.scripts).toEqual(["background.js"]);
  const js = await Bun.file(join(result.outDir, "background.js")).text();
  expect(js).not.toMatch(/^\s*(import|export)\s/m);
});

test("unlisted scripts are emitted and exposed as web-accessible resources, not run automatically", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg");\n`,
    "entrypoints/helper.unlisted.ts": `console.log("helper");\n`,
    "entrypoints/landing/index.html": `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
    "entrypoints/landing/main.ts": `document.title = "landing";\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const files = listFiles(result.outDir);
  expect(files).toContain("helper.js");
  expect(files.some((f) => f.includes("landing") && f.endsWith(".html"))).toBe(true);
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.content_scripts).toBeUndefined();
  expect(manifest.action).toBeUndefined();
  expect(manifest.background).toEqual({ service_worker: "background.js", type: "module" });
  // Current behaviour: unlisted outputs become web_accessible_resources matching every URL.
  expect(manifest.web_accessible_resources).toEqual([{ resources: ["helper.js"], matches: ["<all_urls>"] }]);
});

test("incremental rebuild reuses unaffected passes and rebuilds the affected one", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg v1");\n`,
    ...content("alpha", "https://a.example/*"),
    "entrypoints/popup/index.html": `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`,
    "entrypoints/popup/main.ts": `document.title = "popup";\n`,
  });
  const cache: BuildSessionCache = { entrypointsByDir: new Map(), tailwindPlugins: new Map(), autoFrameworks: new Map() };
  const first = await buildExtension(root, { browser: "chrome", sessionCache: cache });
  expect(first.stageTimings?.skippedPasses ?? []).toEqual([]);

  const bgPath = join(root, "entrypoints", "background.ts");
  await writeFile(bgPath, `console.log("bg v2");\n`);
  const second = await buildExtension(root, { browser: "chrome", sessionCache: cache, changedFile: bgPath });
  const skipped = second.stageTimings?.skippedPasses ?? [];
  expect(skipped).not.toContain("background");
  expect(skipped.length).toBeGreaterThan(0);
  const js = await Bun.file(join(second.outDir, "background.js")).text();
  expect(js).toContain("bg v2");
  // Reused passes still end up in the manifest and on disk.
  const manifest = await Bun.file(second.manifestPath).json();
  const files = new Set(listFiles(second.outDir));
  expect(files.has(manifest.action.default_popup)).toBe(true);
  expect(files.has(manifest.content_scripts[0].js[0])).toBe(true);
});

test("a UI entrypoint with no HTML file is wrapped in a generated page", async () => {
  const root = await project({
    "entrypoints/popup.ts": `document.body.textContent = "no-html popup";\n`,
    "entrypoints/options.ts": `document.body.textContent = "no-html options";\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const files = new Set(listFiles(result.outDir));
  const manifest = await Bun.file(result.manifestPath).json();

  expect(manifest.action.default_popup).toMatch(/popup\.html$/);
  expect(manifest.options_ui.page).toMatch(/options\.html$/);
  expect(files.has(manifest.action.default_popup)).toBe(true);
  expect(files.has(manifest.options_ui.page)).toBe(true);

  const html = await Bun.file(join(result.outDir, manifest.action.default_popup)).text();
  expect(html).toContain('<div id="app"></div>');
  expect(html).toContain("<script");
  // The generated mount files live under the project's .extkit folder, not in the output.
  expect([...files].some((f) => f.endsWith(".mount.ts"))).toBe(false);
  expect(await Bun.file(join(root, ".extkit", "zero-html", "popup.mount.ts")).text()).toContain("popup");
  // The generated source page is part of the contract (exact text, including indentation).
  expect(await Bun.file(join(root, ".extkit", "zero-html", "popup.html")).text()).toBe(`<!doctype html>
<html>
  <head><meta charset="UTF-8" /><title>popup</title></head>
  <body>
    <div id="app"></div>
    <script type="module" src="./popup.mount.ts"></script>
  </body>
</html>
`);
});

test("a React component entrypoint is mounted into #app by the generated page", async () => {
  const root = await project({
    // React is not installed in the temp project, so keep it external; only the generated mount is checked.
    "extkit.config.ts": `import { defineConfig } from "extkitjs";\nexport default defineConfig({ external: ["react", "react-dom/client"], manifest: { name: "Passes" } });\n`,
    "entrypoints/popup.tsx": `export default function Popup() { return null; }\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const mount = await Bun.file(join(root, ".extkit", "zero-html", "popup.mount.ts")).text();
  expect(mount).toContain('import("react-dom/client")');
  expect(mount).toContain('getElementById("app")');
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.action.default_popup).toMatch(/popup\.html$/);
});

test("unlisted scripts are standalone classic scripts named after the entrypoint", async () => {
  const root = await project({
    "entrypoints/background.ts": `console.log("bg");\n`,
    "entrypoints/probe.unlisted.ts": `import { x } from "./shared";\nconsole.log("tag", x, import.meta.env.ENTRYPOINT);\n`,
    "entrypoints/shared.ts": `export const x = 42;\n`,
  });
  const result = await buildExtension(root, { browser: "chrome" });
  const js = await Bun.file(join(result.outDir, "probe.js")).text();
  expect(js).toContain("42");
  // import.meta.env.ENTRYPOINT is replaced with the entrypoint's name.
  expect(js).toContain('"probe"');
  expect(js).not.toMatch(/^\s*(import|export)\s/m);
  // import.meta must not survive in a classic script.
  expect(js).not.toContain("import.meta");
});

// ---- unlisted scripts and web_accessible_resources

const unlistedProject = (config: string) =>
  project({
    "extkit.config.ts": `import { defineConfig } from "extkitjs";\nexport default defineConfig({ ${config} });\n`,
    "entrypoints/background.ts": `console.log("bg");\n`,
    "entrypoints/helper.unlisted.ts": `console.log("helper");\n`,
  });

async function withWarnings<T>(fn: () => Promise<T>): Promise<{ result: T; warnings: string[] }> {
  const warnings: string[] = [];
  const real = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.map(String).join(" "));
  try {
    return { result: await fn(), warnings };
  } finally {
    console.warn = real;
  }
}

test("unlisted scripts default to every website, and the build says so", async () => {
  const root = await unlistedProject(`manifest: { name: "U" }`);
  const { result, warnings } = await withWarnings(() => buildExtension(root, { browser: "chrome" }));
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.web_accessible_resources).toEqual([{ resources: ["helper.js"], matches: ["<all_urls>"] }]);
  const warning = warnings.find((w) => w.includes("helper.js"));
  expect(warning).toContain("every website");
  expect(warning).toContain("unlistedMatches");
});

test("unlistedMatches narrows who can load unlisted scripts, and silences the warning", async () => {
  const root = await unlistedProject(`manifest: { name: "U" }, unlistedMatches: ["https://app.example.com/some/path", "https://docs.example.com/*"]`);
  const { result, warnings } = await withWarnings(() => buildExtension(root, { browser: "chrome" }));
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.web_accessible_resources).toEqual([
    { resources: ["helper.js"], matches: ["https://app.example.com/*", "https://docs.example.com/*"] },
  ]);
  expect(warnings.filter((w) => w.includes("every website"))).toEqual([]);
});

test("a hand-written web_accessible_resources replaces the automatic entry entirely", async () => {
  const root = await unlistedProject(
    `unlistedMatches: ["https://app.example.com/*"], manifest: { name: "U", web_accessible_resources: [{ resources: ["icons/*"], matches: ["https://x.example/*"] }] }`,
  );
  const result = await buildExtension(root, { browser: "chrome" });
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.web_accessible_resources).toEqual([{ resources: ["icons/*"], matches: ["https://x.example/*"] }]);
});

test("MV2 keeps listing unlisted scripts as plain web-accessible resources", async () => {
  const root = await unlistedProject(`manifest: { name: "U" }, unlistedMatches: ["https://app.example.com/*"]`);
  const result = await buildExtension(root, { browser: "chrome", manifestVersion: 2 });
  const manifest = await Bun.file(result.manifestPath).json();
  expect(manifest.web_accessible_resources).toEqual(["helper.js"]);
});

test("suppressWarnings silences the every-website warning without changing the manifest", async () => {
  const root = await unlistedProject(`manifest: { name: "U" }, suppressWarnings: true`);
  const { result, warnings } = await withWarnings(() => buildExtension(root, { browser: "chrome" }));
  expect(warnings.filter((w) => w.includes("every website"))).toEqual([]);
  expect((await Bun.file(result.manifestPath).json()).web_accessible_resources[0].matches).toEqual(["<all_urls>"]);
});

test("audit flags scripts exposed to every website and accepts a narrowed list", async () => {
  const wide = await unlistedProject(`manifest: { name: "U" }, suppressWarnings: true`);
  await buildExtension(wide, { browser: "chrome" });
  const wideReport = await auditExtension(wide, { browser: "chrome" });
  const finding = wideReport.findings.find((f) => f.code === "WAR_CODE_ALL_URLS");
  expect(finding?.level).toBe("warn");
  expect(finding?.message).toContain("helper.js");
  expect(finding?.message).toContain("unlistedMatches");

  const narrow = await unlistedProject(`manifest: { name: "U" }, unlistedMatches: ["https://app.example.com/*"]`);
  await buildExtension(narrow, { browser: "chrome" });
  const narrowReport = await auditExtension(narrow, { browser: "chrome" });
  expect(narrowReport.findings.some((f) => f.code === "WAR_CODE_ALL_URLS")).toBe(false);
});

test("a Svelte component entrypoint is mounted with `mount` on Svelte 5 and `new Component` on Svelte 4", async () => {
  const root = await project({
    "extkit.config.ts": `import { defineConfig } from "extkitjs";\nexport default defineConfig({ external: ["svelte"], manifest: { name: "Passes" } });\n`,
    "entrypoints/popup.svelte": `<p>hi</p>\n`,
  });
  // The component is not compiled here (no Svelte plugin in the temp project); only the generated mount file is checked.
  await buildExtension(root, { browser: "chrome" }).catch(() => undefined);
  const mount = await Bun.file(join(root, ".extkit", "zero-html", "popup.mount.ts")).text();
  expect(mount).toContain('import * as svelte from "svelte"');
  expect(mount).toContain('typeof (svelte as any).mount === "function"');
  expect(mount).toContain("new (App as any)({ target })");
  expect(mount).not.toContain('import { mount } from "svelte"'); // a named import fails to bundle against Svelte 4
});
