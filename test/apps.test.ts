// `apps`: several extensions from one codebase (src/shared + src/apps/<name>), built one at a time with --app.
import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, loadConfig } from "../src";
import { ALL_APPS, chooseApp, listApps, mapChangedToStage, mergeManifests } from "../src/build/apps";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function suite(merge = false): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-apps-"));
  dirs.push(root);
  const w = (path: string, text: string) => Bun.write(join(root, path), text);
  await w("package.json", JSON.stringify({ name: "suite", version: "1.0.0", private: true }));
  await w("extkit.config.ts", `export default { apps: { ${merge ? "merge: { background: true }" : ""} }, manifest: ({ app }) => ({ name: "Suite " + app, version: "1.0.0", description: "shared", permissions: ["storage"] }) };\n`);
  await w("src/shared/lib/hello.ts", `export const hello = "hello from the shared lib";\n`);
  await w("src/shared/entrypoints/popup/index.html", `<!doctype html><title>popup</title><script type="module" src="./main.ts"></script>\n`);
  await w("src/shared/entrypoints/popup/main.ts", `import { hello } from "../../lib/hello"; document.body.textContent = hello;\n`);
  await w("src/shared/entrypoints/background.ts", `console.log("shared background");\n`);
  await w("src/shared/public/shared.txt", "shared file");
  await w("src/shared/public/_locales/en/messages.json", JSON.stringify({ a: { message: "shared a" }, b: { message: "shared b" } }));
  await w("src/apps/alpha/entrypoints/background.ts", `console.log("alpha background");\n`);
  await w("src/apps/alpha/manifest.json", JSON.stringify({ description: "the alpha app" }));
  await w("src/apps/alpha/public/alpha.txt", "alpha file");
  await w("src/apps/alpha/public/_locales/en/messages.json", JSON.stringify({ b: { message: "alpha b" } }));
  await w("src/apps/beta/entrypoints/options.html", `<!doctype html><title>beta options</title>\n`);
  await w("src/apps/beta/entrypoints/popup.html", `<!doctype html><title>beta popup</title>\n`);
  return root;
}

test("the apps are the folders under src/apps, and one must be named when there are several", async () => {
  const root = await suite();
  const cfg = await loadConfig(root, { app: ALL_APPS });
  expect(cfg.appNames).toEqual(["alpha", "beta"]);
  const src = join(root, "src");
  expect(listApps(src, {})).toEqual(["alpha", "beta"]);
  expect(chooseApp(src, {}, "beta")).toBe("beta");
  expect(chooseApp(src, { default: "alpha" }, undefined)).toBe("alpha");
  expect(() => chooseApp(src, {}, undefined)).toThrow("several apps (alpha, beta)");
  expect(() => chooseApp(src, {}, "gamma")).toThrow('no app "gamma"');
  expect(() => chooseApp(src, {}, "../x")).toThrow("no app");
  await expect(loadConfig(root, {})).rejects.toThrow("Name one");
});

test("an app is built from the shared files with its own laid over them, into dist/<app>/", async () => {
  const root = await suite();
  const built = await buildExtension(root, { app: "alpha" });
  expect(built.outDir).toBe(join(root, "dist", "alpha", "chrome-mv3"));
  const manifest = JSON.parse(await Bun.file(join(built.outDir, "manifest.json")).text());
  // The manifest function sees the app, and the app's manifest.json is laid over the config's.
  expect(manifest).toMatchObject({ name: "Suite alpha", description: "the alpha app", action: { default_popup: "popup/index.html" } });
  // The app's background replaced the shared one (same name).
  expect(await Bun.file(join(built.outDir, "background.js")).text()).toContain("alpha background");
  expect(await Bun.file(join(built.outDir, "background.js")).text()).not.toContain("shared background");
  // The shared popup works: it imports a shared file by a relative path.
  const chunks = await Array.fromAsync(new Bun.Glob("chunks/*.js").scan({ cwd: built.outDir }));
  expect((await Promise.all(chunks.map((c) => Bun.file(join(built.outDir, c)).text()))).join("")).toContain("hello from the shared lib");
  // Public files: both layers; locales are merged with the app's messages winning.
  expect(existsSync(join(built.outDir, "shared.txt"))).toBe(true);
  expect(existsSync(join(built.outDir, "alpha.txt"))).toBe(true);
  expect(JSON.parse(await Bun.file(join(built.outDir, "_locales/en/messages.json")).text())).toEqual({ a: { message: "shared a" }, b: { message: "alpha b" } });
});

test("another app has its own entrypoints, and an app's popup.html replaces the shared popup/ folder", async () => {
  const root = await suite();
  const built = await buildExtension(root, { app: "beta" });
  expect(built.outDir).toBe(join(root, "dist", "beta", "chrome-mv3"));
  expect(existsSync(join(built.outDir, "alpha.txt"))).toBe(false);
  const manifest = JSON.parse(await Bun.file(join(built.outDir, "manifest.json")).text());
  expect(manifest.name).toBe("Suite beta");
  expect(manifest.action.default_popup).toBe("popup.html");
  expect(manifest.options_page ?? manifest.options_ui?.page).toBe("options.html");
  expect(await Bun.file(join(built.outDir, "popup.html")).text()).toContain("beta popup");
  expect(existsSync(join(built.outDir, "popup", "index.html"))).toBe(false);
  // The shared background has no app counterpart in beta, so it is used.
  expect(await Bun.file(join(built.outDir, "background.js")).text()).toContain("shared background");
});

test("with merge.background both backgrounds run, the shared one first", async () => {
  const root = await suite(true);
  const built = await buildExtension(root, { app: "alpha" });
  const js = await Bun.file(join(built.outDir, "background.js")).text();
  expect(js.indexOf("shared background")).toBeGreaterThan(-1);
  expect(js.indexOf("shared background")).toBeLessThan(js.indexOf("alpha background"));
});

test("what another app calls does not need a permission in this one", async () => {
  const root = await suite();
  await Bun.write(join(root, "src/apps/beta/entrypoints/background.ts"), `chrome.alarms.create("x", { delayInMinutes: 1 });\n`);
  // alpha builds: it does not use alarms. beta is stopped by the missing permission, which is its own.
  await buildExtension(root, { app: "alpha" });
  await expect(buildExtension(root, { app: "beta" })).rejects.toThrow("check failed");
});

test("--app without apps in the config is an error naming the fix", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-apps-none-"));
  dirs.push(root);
  await Bun.write(join(root, "package.json"), `{"name":"x","version":"1.0.0"}`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), "<!doctype html><title>p</title>\n");
  await expect(loadConfig(root, { app: "alpha" })).rejects.toThrow('needs "apps"');
});

test("build --all-apps builds every app and --app picks one, from the command line", async () => {
  const root = await suite();
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const all = Bun.spawnSync([process.execPath, cli, "build", root, "--all-apps"], { env: { ...process.env, EXTKIT_APP: "" } });
  expect(all.exitCode).toBe(0);
  expect(existsSync(join(root, "dist", "alpha", "chrome-mv3", "manifest.json"))).toBe(true);
  expect(existsSync(join(root, "dist", "beta", "chrome-mv3", "manifest.json"))).toBe(true);
  const none = Bun.spawnSync([process.execPath, cli, "build", root], { env: { ...process.env, EXTKIT_APP: "" } });
  expect(none.exitCode).toBe(1);
  expect(none.stderr.toString()).toContain("Name one");
});

test("merge keeps both scripts of a plain entrypoint, and an app's manifest.json is merged into the manifest, not laid over it", async () => {
  const root = await suite();
  const w = (p: string, t: string) => Bun.write(join(root, p), t);
  await w("extkit.config.ts", `export default { apps: { merge: { background: true, helper: true, popup: true, content: true } }, manifest: ({ app }) => ({ name: "S " + app, version: "1.0.0", description: "d", permissions: ["storage"], commands: { one: { description: "shared one" } }, icons: { "16": "i16.png" } }) };\n`);
  await w("src/shared/entrypoints/helper.ts", `console.log("shared helper");\n`);
  await w("src/apps/alpha/entrypoints/helper.js", `console.log("alpha helper");\n`);
  await w("src/shared/entrypoints/content.ts", `export default { matches: ["*://a/*"], main() {} };\n`);
  await w("src/apps/alpha/entrypoints/content.ts", `export default { matches: ["*://b/*"], main() {} };\n`);
  await w("src/apps/alpha/manifest.json", JSON.stringify({ permissions: ["alarms", "storage"], commands: { two: { description: "alpha two" } }, icons: { "48": "i48.png" }, description: "the alpha app" }));
  const cfg = await loadConfig(root, { app: "alpha" });
  const staged = join(cfg.app!.srcDir, "entrypoints");
  // Both helpers are kept (a .ts and a .js merge), shared first; the content script is the app's own, because two default exports cannot be joined.
  expect(await Bun.file(join(staged, "helper.ts")).text()).toBe(`import "./helper-shared";\nimport "./helper-app";\n`);
  expect(await Bun.file(join(staged, "helper-shared.ts")).text()).toContain("shared helper");
  expect(await Bun.file(join(staged, "helper-app.js")).text()).toContain("alpha helper");
  expect(existsSync(join(staged, "helper.js"))).toBe(false);
  expect(existsSync(join(staged, "popup", "index.html"))).toBe(true);
  expect(await Bun.file(join(staged, "content.ts")).text()).toContain("*://b/*");
  expect(existsSync(join(staged, "content-shared.ts"))).toBe(false);
  expect(cfg.manifest).toMatchObject({
    description: "the alpha app",
    permissions: ["storage", "alarms"],
    commands: { one: { description: "shared one" }, two: { description: "alpha two" } },
    icons: { "16": "i16.png", "48": "i48.png" },
  });
});

test("mergeManifests joins lists without repeats and merges objects by key", () => {
  expect(mergeManifests({ a: [1, 2], o: { x: 1, y: { z: 1 } }, s: "base" }, { a: [2, 3], o: { y: { w: 2 } }, s: "over", n: 1 })).toEqual({ a: [1, 2, 3], o: { x: 1, y: { z: 1, w: 2 } }, s: "over", n: 1 });
  expect(mergeManifests({ a: [1] }, { a: "not a list" })).toEqual({ a: "not a list" });
});

test("a stylesheet named by path in merge keeps both files, the shared rules first, and what imports it is unchanged", async () => {
  const root = await suite();
  const w = (p: string, t: string) => Bun.write(join(root, p), t);
  await w("src/shared/entrypoints/popup/main.ts", `import "../../styles/theme.css"; document.body.textContent = "x";\n`);
  await w("src/shared/styles/theme.css", `.shared-rule { color: red; }\n`);
  await w("src/apps/alpha/styles/theme.css", `.alpha-rule { color: blue; }\n`);
  const cssOf = async (outDir: string): Promise<string> => {
    const files = await Array.fromAsync(new Bun.Glob("**/*.css").scan({ cwd: outDir }));
    return (await Promise.all(files.map((f) => Bun.file(join(outDir, f)).text()))).join("\n");
  };

  // Without merge, the app's file replaces the shared one.
  const replaced = await cssOf((await buildExtension(root, { app: "alpha" })).outDir);
  expect(replaced).toContain("alpha-rule");
  expect(replaced).not.toContain("shared-rule");

  await w("extkit.config.ts", `export default { apps: { merge: { "styles/theme.css": true } }, manifest: ({ app }) => ({ name: "Suite " + app, version: "1.0.0", description: "d" }) };\n`);
  const merged = await cssOf((await buildExtension(root, { app: "alpha" })).outDir);
  expect(merged.indexOf("shared-rule")).toBeGreaterThan(-1);
  expect(merged.indexOf("shared-rule")).toBeLessThan(merged.indexOf("alpha-rule"));

  // An app with no file of its own at that path just uses the shared one (nothing to merge).
  const beta = await cssOf((await buildExtension(root, { app: "beta" })).outDir);
  expect(beta).not.toContain("alpha-rule");
});

test("dev: a save in a merged stylesheet or a merged script of either layer rebuilds the page that uses it", async () => {
  const root = await suite();
  const w = (p: string, t: string) => Bun.write(join(root, p), t);
  await w("extkit.config.ts", `export default { apps: { merge: { "styles/theme.css": true, background: true } }, manifest: ({ app }) => ({ name: "Suite " + app, version: "1.0.0", description: "d" }) };\n`);
  await w("src/shared/entrypoints/popup/main.ts", `import "../../styles/theme.css"; document.body.textContent = "x";\n`);
  await w("src/shared/styles/theme.css", `.shared-rule { color: red; }\n`);
  await w("src/apps/alpha/styles/theme.css", `.alpha-rule { color: blue; }\n`);
  const cache = { entrypointsByDir: new Map(), tailwindPlugins: new Map(), autoFrameworks: new Map() } as import("../src/build").BuildSessionCache;
  const read = async (outDir: string, glob: string) => (await Promise.all((await Array.fromAsync(new Bun.Glob(glob).scan({ cwd: outDir }))).map((f) => Bun.file(join(outDir, f)).text()))).join("\n");
  const rebuild = async (saved: string) => {
    const cfg = await loadConfig(root, { app: "alpha" });
    const changed = cfg.app ? mapChangedToStage(root, cfg.app, [saved]) : [saved];
    return (await buildExtension(root, { app: "alpha", sessionCache: cache, mode: "development", devReloadPort: 1, changedFiles: changed })).outDir;
  };
  await buildExtension(root, { app: "alpha", sessionCache: cache, mode: "development", devReloadPort: 1 });

  await w("src/shared/styles/theme.css", `.shared-rule { color: green; }\n`);
  expect(await read(await rebuild("src/shared/styles/theme.css"), "**/*.css")).toContain("green");
  await w("src/apps/alpha/styles/theme.css", `.alpha-rule { color: purple; }\n`);
  expect(await read(await rebuild("src/apps/alpha/styles/theme.css"), "**/*.css")).toContain("purple");
  // A merged script: its two files are staged under other names, and a save in either must still rebuild.
  await w("src/shared/entrypoints/background.ts", `console.log("shared background v2");\n`);
  expect(await read(await rebuild("src/shared/entrypoints/background.ts"), "**/*.js")).toContain("shared background v2");
  await w("src/apps/alpha/entrypoints/background.ts", `console.log("alpha background v2");\n`);
  expect(await read(await rebuild("src/apps/alpha/entrypoints/background.ts"), "**/*.js")).toContain("alpha background v2");
}, 60_000);

test("a name in merge that neither layer has is warned about, since it is most likely a typo", async () => {
  const root = await suite();
  await Bun.write(join(root, "extkit.config.ts"), `export default { apps: { merge: { "styles/thme.css": true, backgroud: true, background: true } }, manifest: ({ app }) => ({ name: "S " + app, version: "1.0.0", description: "d" }) };\n`);
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
  try {
    await buildExtension(root, { app: "alpha" });
  } finally {
    console.warn = original;
  }
  expect(warnings.some((w) => w.includes('"styles/thme.css"') && w.includes("stylesheet"))).toBe(true);
  expect(warnings.some((w) => w.includes('"backgroud"'))).toBe(true);
  expect(warnings.some((w) => w.includes('"background"'))).toBe(false); // that one exists
});

test("an app's own extkit.config is laid over the project's: objects merge, lists join, other values win, and the layout keys stay the project's", async () => {
  const root = await suite();
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
  try {
    await Bun.write(
      join(root, "extkit.config.ts"),
      `export default { apps: {}, sourcemap: "none", define: { SHARED: "1", BOTH: "project" }, manifest: ({ app }) => ({ name: "Suite " + app, version: "1.0.0", description: "shared", permissions: ["storage"] }) };\n`,
    );
    await Bun.write(
      join(root, "src/apps/alpha/extkit.config.ts"),
      `export default { sourcemap: "inline", define: { BOTH: "alpha", OWN: "2" }, srcDir: "elsewhere", manifest: { permissions: ["alarms"], name: "Alpha Pro" } };\n`,
    );
    const alpha = await loadConfig(root, { app: "alpha" });
    expect(alpha.sourcemap).toBe("inline");
    expect(alpha.define).toMatchObject({ SHARED: "1", BOTH: "alpha", OWN: "2" });
    // The manifest of the app's config is merged over the function of the project's: its name wins, the permissions are joined.
    expect(alpha.manifest).toMatchObject({ name: "Alpha Pro", description: "the alpha app", permissions: ["storage", "alarms"] });
    expect(warnings.join("\n")).toContain('src/apps/alpha/extkit.config.ts: "srcDir" is set by the project');
    // Another app is not affected by it.
    const beta = await loadConfig(root, { app: "beta" });
    expect(beta.sourcemap).toBe("none");
    expect(beta.define).toEqual({ SHARED: "1", BOTH: "project" });
    expect(beta.manifest).toMatchObject({ name: "Suite beta" });
    // The config file is read, not built into the extension.
    expect(existsSync(join(root, ".extkit/apps/alpha/src/extkit.config.ts"))).toBe(false);
  } finally {
    console.warn = warn;
  }
});

test("an app's config can be JSON, and a broken one names its file", async () => {
  const root = await suite();
  await Bun.write(join(root, "src/apps/beta/extkit.config.jsonc"), `{ // beta only\n "sourcemap": "linked" }\n`);
  expect((await loadConfig(root, { app: "beta" })).sourcemap).toBe("linked");
  await Bun.write(join(root, "src/apps/alpha/extkit.config.ts"), `export default { sourcemap: ;\n`);
  await expect(loadConfig(root, { app: "alpha" })).rejects.toThrow("src/apps/alpha/extkit.config.ts");
});
