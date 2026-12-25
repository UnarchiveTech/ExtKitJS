import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const LISTENER = `import { defineBackground } from "extkitjs/client";
export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => console.log("installed"));
});
`;

async function project(background: string, config = ""): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-bg-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`,
  );
  await Bun.write(join(dir, "entrypoints", "background.ts"), background);
  return dir;
}

async function build(dir: string, browser: "chrome" | "firefox", manifestVersion: 2 | 3 = 3) {
  const res = await buildExtension(dir, { browser, manifestVersion });
  const manifest = JSON.parse(await Bun.file(res.manifestPath).text()) as { background: Record<string, unknown> };
  const js = await Bun.file(join(res.outDir, "background.js")).text();
  return { manifest, js };
}

const hasModuleSyntax = (js: string) => /(^|[;}\n])\s*(export\s*[{*d]|import\s*[{*"'])/.test(js);

test("by default the background is a classic script and the manifest does not say module, in Chrome and Firefox", async () => {
  const dir = await project(LISTENER);
  for (const browser of ["chrome", "firefox"] as const) {
    const { manifest, js } = await build(dir, browser);
    expect(hasModuleSyntax(js), browser).toBe(false);
    expect(manifest.background.type, browser).toBeUndefined();
  }
});

test("the classic background still registers its listeners", async () => {
  const dir = await project(LISTENER);
  const { js } = await build(dir, "chrome");
  const listeners: Array<() => void> = [];
  const g = globalThis as unknown as { chrome?: unknown };
  const before = g.chrome;
  g.chrome = { runtime: { onInstalled: { addListener: (f: () => void) => listeners.push(f) } } };
  try {
    new Function(js)();
  } finally {
    g.chrome = before;
  }
  expect(listeners).toHaveLength(1);
});

test("top-level await falls back to a module and the manifest says so", async () => {
  const dir = await project(`import { defineBackground } from "extkitjs/client";
const text = await fetch("data:text/plain,hi").then((r) => r.text());
export default defineBackground(() => { console.log(text); });
`);
  const { manifest } = await build(dir, "chrome");
  expect(manifest.background.type).toBe("module");
});

test("background.type decides: module always writes type module, classic fails when it cannot", async () => {
  const mod = await project(LISTENER, `background: { type: "module" }`);
  const m = await build(mod, "chrome");
  expect(m.manifest.background.type).toBe("module");
  expect(hasModuleSyntax(m.js)).toBe(true);

  const tla = `export default defineBackground(() => {});\nawait Promise.resolve();\n`;
  const classic = await project(tla, `background: { type: "classic" }`);
  await expect(build(classic, "chrome")).rejects.toThrow();
});

test("Manifest V2 is unchanged: a classic script with no type", async () => {
  const dir = await project(LISTENER);
  const { manifest, js } = await build(dir, "chrome", 2);
  expect(manifest.background.type).toBeUndefined();
  expect(hasModuleSyntax(js)).toBe(false);
});

test("a dynamic import() never ends up in a classic background", async () => {
  const dir = await project(`export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(async () => { (await import("./lazy")).run(); });
});
`);
  await Bun.write(join(dir, "entrypoints", "lazy.ts"), `export const run = () => console.log("lazy");\n`);
  const { manifest, js } = await build(dir, "chrome");
  // Bun may bundle the import in; if a real import() is left, the background must be a module.
  if (/(?:^|[^.\w$])import\s*\(/.test(js)) expect(manifest.background.type).toBe("module");
  else expect(manifest.background.type).toBeUndefined();
});

test("the word import in a string is not a dynamic import: the background stays classic", async () => {
  const dir = await project(`export default defineBackground(() => {
  console.log("Backup file is too large to import (50 MB maximum)");
  const note = 'import (and export) are words';
  console.log(note);
});
`);
  const { manifest, js } = await build(dir, "chrome");
  expect(js).toContain("too large to import (50 MB maximum)");
  expect(manifest.background.type).toBeUndefined();
});

test("a real import() that stays in the output makes the background a module", async () => {
  const dir = await project(
    `export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(async () => { await import("left-alone-pkg"); });
});
`,
    `external: ["left-alone-pkg"]`,
  );
  const { manifest, js } = await build(dir, "chrome");
  expect(js).toMatch(/import\(\s*["']left-alone-pkg["']\s*\)/);
  expect(manifest.background.type).toBe("module");
});

test("hasDynamicImport reads the code, not the text", async () => {
  const { hasDynamicImport } = await import("../src/build/pass-background");
  expect(hasDynamicImport("a.js", `console.log("import (x)")`)).toBe(false);
  expect(hasDynamicImport("a.js", `/* import("x") */ const a = 1;`)).toBe(false);
  expect(hasDynamicImport("a.js", "const s = `import(${1})`;")).toBe(false);
  expect(hasDynamicImport("a.js", `const m = import("./x");`)).toBe(true);
  expect(hasDynamicImport("a.js", `(async()=>{await import(p)})()`)).toBe(true);
  expect(hasDynamicImport("a.js", `this is not code (`)).toBe(false); // no import in it at all
  expect(hasDynamicImport("a.js", `import("x" (`)).toBe(true); // unreadable and mentions import: take the safe side
});

test("the build result says how the background was built and why", async () => {
  const classic = await buildExtension(await project(LISTENER), { browser: "chrome" });
  expect(classic.background).toBe("classic");

  const dir = await project(
    `export default defineBackground(() => { chrome.runtime.onInstalled.addListener(async () => { await import("left-alone-pkg"); }); });\n`,
    `external: ["left-alone-pkg"]`,
  );
  const mod = await buildExtension(dir, { browser: "chrome" });
  expect(mod.background).toBe('module (it calls import("left-alone-pkg"), which a classic service worker cannot)');

  const forced = await buildExtension(await project(LISTENER, `background: { type: "module" }`), { browser: "chrome" });
  expect(forced.background).toBe('module (background.type is "module")');
  const mv2 = await buildExtension(await project(LISTENER), { browser: "chrome", manifestVersion: 2 });
  expect(mv2.background).toBe("classic (Manifest V2)");
});
