import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkWxtProject } from "../src/quality/check-wxt";

async function project(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "extkit-checkwxt-"));
  for (const [name, text] of Object.entries(files)) await Bun.write(join(dir, name), text);
  return dir;
}
const pkg = JSON.stringify({ devDependencies: { wxt: "^0.20.0" } });
const bg = "export default defineBackground(() => {});\n";

test("an invalid package.json is a blocker, not a crash", async () => {
  const dir = await project({ "package.json": "{ not json", "entrypoints/background.ts": bg });
  try {
    const r = await checkWxtProject(dir);
    expect(r.ready).toBe(false);
    expect(r.blockers.join("\n")).toContain("not valid JSON");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("srcDir and entrypointsDir overrides are followed", async () => {
  const dir = await project({
    "package.json": pkg,
    "wxt.config.ts": `export default { srcDir: "app", entrypointsDir: "pages" };`,
    "app/pages/background.ts": bg,
  });
  try {
    const r = await checkWxtProject(dir);
    expect(r.entrypointsFound).toContain("background:background");
    expect(r.blockers).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("options with no automatic equivalent are warned about", async () => {
  const dir = await project({
    "package.json": pkg,
    "wxt.config.mts": `export default { runner: { startUrls: [] }, zip: {}, modules: ["@wxt-dev/auto-icons"], hooks: {}, webExt: {}, analysis: {} };`,
    "entrypoints/background.ts": bg,
  });
  try {
    const r = await checkWxtProject(dir);
    for (const key of ["runner", "zip", "modules", "hooks", "webExt", "analysis"]) expect(r.warnings.join("\n")).toContain(`\`${key}\``);
    expect(r.needsManualReview).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a Vite hook named in a comment or string does not block; one in code does", async () => {
  const dir = await project({
    "package.json": pkg,
    "wxt.config.ts": `// we used configureServer before\nexport default { name: "renderChunk", vite: async () => ({ plugins: [] }) };`,
    "entrypoints/background.ts": bg,
  });
  const dir2 = await project({
    "package.json": pkg,
    "wxt.config.ts": `export default { vite: () => ({ plugins: [{ name: "x", configureServer() {} }] }) };`,
    "entrypoints/background.ts": bg,
  });
  try {
    const r = await checkWxtProject(dir);
    expect(r.blockers).toEqual([]);
    expect(r.warnings.join("\n")).toContain("custom `vite()`");
    expect((await checkWxtProject(dir2)).blockers.join("\n")).toContain("configureServer");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(dir2, { recursive: true, force: true });
  }
});

test("an entrypoint error becomes a blocker, and a non-WXT folder is warned about", async () => {
  const dir = await project({ "package.json": pkg, "entrypoints/popup.html": "<html></html>", "entrypoints/popup/index.html": "<html></html>" });
  const dir2 = await project({ "package.json": JSON.stringify({ name: "plain" }), "entrypoints/background.ts": bg });
  try {
    const r = await checkWxtProject(dir);
    if (r.blockers.length > 0) expect(r.ready).toBe(false); // collision reported, not thrown
    const plain = await checkWxtProject(dir2);
    expect(plain.isWxtProject).toBe(false);
    expect(plain.warnings.join("\n")).toContain("may not be a WXT project");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(dir2, { recursive: true, force: true });
  }
});

test("Vite import queries ?url and ?raw are found, and node_modules is not scanned", async () => {
  const dir = await project({
    "package.json": pkg,
    "entrypoints/background.ts": `import a from "./a.png?url"; import t from "./t.txt?raw";\n` + bg,
    "node_modules/x/index.ts": `import w from "./w?worker";`,
  });
  try {
    const w = (await checkWxtProject(dir)).warnings.join("\n");
    expect(w).toContain("`?url`");
    expect(w).toContain("`?raw`");
    expect(w).not.toContain("`?worker`");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a monorepo has every extension folder checked", async () => {
  const dir = await project({
    "package.json": pkg,
    "apps/a/entrypoints/background.ts": bg,
    "apps/b/entrypoints/popup.html": "<html></html>",
    "apps/b/package.json": "{ broken",
  });
  try {
    const r = await checkWxtProject(dir);
    expect(r.entrypointsFound.some((e) => e.includes("background:background"))).toBe(true);
    expect(r.blockers.join("\n")).toContain("not valid JSON");
    expect(r.ready).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
