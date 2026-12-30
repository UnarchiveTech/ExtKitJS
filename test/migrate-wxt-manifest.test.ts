import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateWxtProject } from "../src/migrate/wxt-migrate";
import { extractManifestSource } from "../src/migrate/wxt-config-source";
import { loadConfig } from "../src/config";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const WXT_CONFIG = `import { defineConfig } from "wxt";
import type { ConfigEnv } from "wxt";

const VERSION = process.env.VERSION_OVERRIDE ?? "3.0.0";
const devHosts = ["http://localhost/*"];

export default defineConfig({
  srcDir: "src",
  manifest: (env: ConfigEnv) => ({
    name: "Mask It",
    version: VERSION,
    permissions: ["storage"],
    host_permissions: env.command === "serve" ? devHosts : [],
    ...(env.browser === "firefox" && env.manifestVersion === 2 ? { browser_specific_settings: { gecko: { id: "mask@example.com" } } } : {}),
  }),
});
`;

async function wxtProject(config = WXT_CONFIG, files: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-wxtman-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0", devDependencies: { wxt: "^0.21.5" } }));
  await Bun.write(join(dir, "wxt.config.ts"), config);
  await Bun.write(join(dir, "src", "entrypoints", "background.ts"), "export default defineBackground(() => {});\n");
  for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
  return dir;
}

test("a plain object manifest is left to the normal path; a function or env-reading one is copied as written", () => {
  expect(extractManifestSource(`export default defineConfig({ manifest: { name: "A", permissions: ["storage"] } });`)).toBeUndefined();
  const fn = extractManifestSource(WXT_CONFIG)!;
  expect(fn.expression.startsWith("(env: ConfigEnv) =>")).toBe(true);
  // The constants the function reads come along, in file order; the wxt type import does not.
  expect(fn.preamble).toEqual([`const VERSION = process.env.VERSION_OVERRIDE ?? "3.0.0";`, `const devHosts = ["http://localhost/*"];`]);
  expect(fn.droppedWxtNames).toEqual(["ConfigEnv"]);
  const env = extractManifestSource(`export default { manifest: { version: process.env.V } };`)!;
  expect(env.expression).toContain("process.env.V");
  expect(extractManifestSource("this is not code (")).toBeUndefined();
  // A key called like a constant does not pull the constant in.
  const keyOnly = extractManifestSource(`const version = "1";\nexport default { manifest: () => ({ version: "2" }) };`)!;
  expect(keyOnly.preamble).toEqual([]);
});

test("migrate keeps the manifest function, so version, dev permissions and the Firefox switch are decided at build time", async () => {
  const dir = await wxtProject();
  const res = await migrateWxtProject(dir, { dryRun: false });
  const text = await Bun.file(join(dir, "extkit.config.ts")).text();
  expect(text).toContain(`const VERSION = process.env.VERSION_OVERRIDE ?? "3.0.0";`);
  expect(text).toContain("env.command");
  expect(text).not.toContain(`"version": "3.0.0"`);
  expect(res.warnings.join("\n")).toContain("ConfigEnv");

  // Each load runs in a process of its own: a config module is evaluated once per process.
  const load = async (browser: string, manifestVersion: number, mode: string, override?: string) => {
    const code = `import { loadConfig } from ${JSON.stringify(join(import.meta.dir, "../src/config"))};
      const c = await loadConfig(${JSON.stringify(dir)}, { browser: ${JSON.stringify(browser)}, manifestVersion: ${manifestVersion}, mode: ${JSON.stringify(mode)} });
      console.log(JSON.stringify(c.manifest));`;
    const env: Record<string, string> = { ...(process.env as Record<string, string>) };
    delete env.VERSION_OVERRIDE;
    if (override) env.VERSION_OVERRIDE = override;
    const p = Bun.spawn([process.execPath, "-e", code], { env, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(p.stdout).text();
    await p.exited;
    return JSON.parse(out.trim().split("\n").pop()!) as Record<string, unknown>;
  };
  const build = await load("chrome", 3, "production", "9.9.9");
  expect(build.version).toBe("9.9.9");
  expect(build.host_permissions).toEqual([]);
  expect((await load("chrome", 3, "production")).version).toBe("3.0.0");
  expect((await load("chrome", 3, "development")).host_permissions).toEqual(["http://localhost/*"]);
  const ff = await load("firefox", 2, "production");
  expect((ff.browser_specific_settings as { gecko: { id: string } }).gecko.id).toBe("mask@example.com");
});

test("test mocks of wxt/* follow the source imports, also in a test folder next to src", async () => {
  const dir = await wxtProject(`import { defineConfig } from "wxt";\nexport default defineConfig({ srcDir: "src" });\n`, {
    "src/a.test.ts": `import { mock } from "bun:test";\nmock.module('wxt/browser', () => ({}));\nvi.mock("wxt/storage", () => ({}));\nconst m = await vi.importActual("wxt/utils/storage");\njest.mock('wxt/utils/define-background');\nimport { browser } from "wxt/browser";\n`,
    "tests/b.test.ts": `mock.module("wxt/browser", () => ({}));\n`,
  });
  await migrateWxtProject(dir, { dryRun: false });
  for (const f of ["src/a.test.ts", "tests/b.test.ts"]) {
    const t = await Bun.file(join(dir, f)).text();
    expect(t, f).not.toContain("wxt/");
    expect(t, f).toContain('"extkitjs/client"');
  }
  expect(await Bun.file(join(dir, "src/a.test.ts")).text()).toContain(`mock.module("extkitjs/client"`);
});

const WXT_WITH_PLUGIN = `import { defineConfig } from "wxt";
import { jsoncAsJsonPlugin } from "./plugins/jsonc";

export default defineConfig({
  srcDir: "src",
  vite: () => ({ plugins: [jsoncAsJsonPlugin({ strip: true })] }),
});
`;

async function pluginProject(): Promise<string> {
  const dir = await wxtProject(WXT_WITH_PLUGIN, { "plugins/jsonc.ts": "export const jsoncAsJsonPlugin = (o: unknown) => ({ name: 'jsonc', o });\n" });
  // extkitjs is a dependency, so the new config may import from it.
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0", devDependencies: { wxt: "^0.21.5", extkitjs: "^1.0.0" } }));
  return dir;
}

test("a Vite plugin that is not carried over gets a note with where it comes from and the line to add", async () => {
  const dir = await pluginProject();
  const res = await migrateWxtProject(dir, { dryRun: false });
  const text = res.warnings.join("\n");
  expect(text).toContain("jsoncAsJsonPlugin (from ./plugins/jsonc)");
  expect(text).toContain("by its name it reads or rewrites JSON files");
  expect(text).toContain("fromVitePlugin(jsoncAsJsonPlugin({ strip: true }))");
  expect(text).toContain("--wrap-vite-plugins");
  expect(await Bun.file(join(dir, "extkit.config.ts")).text()).not.toContain("fromVitePlugin");
});

test("--wrap-vite-plugins adds the plugin to the new config inside fromVitePlugin, with its import", async () => {
  const dir = await pluginProject();
  const res = await migrateWxtProject(dir, { dryRun: false, wrapVitePlugins: true });
  const config = await Bun.file(join(dir, "extkit.config.ts")).text();
  expect(config).toContain('import { defineConfig, fromVitePlugin } from "extkitjs";');
  expect(config).toContain('import { jsoncAsJsonPlugin } from "./plugins/jsonc";');
  expect(config).toContain("plugins: [fromVitePlugin(jsoncAsJsonPlugin({ strip: true }))]");
  expect(res.warnings.join("\n")).toContain("added to extkit.config.ts as fromVitePlugin(");
});

test("a constant that is filled in by a later if/else keeps that block, and top-level calls are reported", async () => {
  const dir = await wxtProject(
    `import { defineConfig } from "wxt";
import { readFileSync } from "node:fs";
import type { PackageJson } from "type-fest";
import { syncCapabilities } from "./scripts/sync";

let pkg: PackageJson;
if (process.env.USE_OTHER) {
  pkg = { version: "9.9.9" } as PackageJson;
} else {
  pkg = JSON.parse(readFileSync("package.json", "utf8"));
}
syncCapabilities(__dirname);

export default defineConfig({
  manifest: () => ({ name: "X", version: pkg.version! }),
});
`,
    {},
  );
  const res = await migrateWxtProject(dir, { dryRun: false });
  const config = await Bun.file(join(dir, "extkit.config.ts")).text();
  expect(config).toContain("let pkg: PackageJson;");
  expect(config).toContain('pkg = JSON.parse(readFileSync("package.json", "utf8"));');
  expect(config).toContain('import type { PackageJson } from "type-fest";');
  expect(config).toContain('import { readFileSync } from "node:fs";');
  expect(config).not.toContain("syncCapabilities");
  expect(res.warnings.join("\n")).toContain("line 12: syncCapabilities(__dirname);");
});

test("a config with top-level await loads, so a migrated config that reads package.json at the top level builds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-tla-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "t", version: "4.5.6" }));
    await Bun.write(
      join(dir, "extkit.config.ts"),
      `let pkg: { version: string };\nif (process.env.NOPE) { pkg = { version: "0" }; } else { pkg = await Bun.file("${join(dir, "package.json").replaceAll("\\", "/")}").json(); }\nexport default { manifest: { name: "T", version: pkg.version } };\n`,
    );
    const config = await loadConfig(dir);
    expect((config.manifest as { version: string }).version).toBe("4.5.6");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
