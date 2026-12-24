import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension, buildExtension, initProject } from "../src";
import type { InitTemplate } from "../src/project/init";

const TEMPLATES: InitTemplate[] = ["vanilla-ts", "react-ts", "vue-ts", "svelte-ts", "solid-ts", "webmcp", "workflow"];
const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function scaffold(template: InitTemplate) {
  const root = await mkdtemp(join(tmpdir(), `extkit-init-${template}-`));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, template);
  return dir;
}

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && /\.(ts|tsx|js|vue|svelte)$/.test(entry.name)) {
      out.push(join(entry.parentPath, entry.name));
    }
  }
  return out;
}

for (const template of TEMPLATES) {
  test(`init ${template}: depends on the real npm package name and installs from the right place`, async () => {
    const dir = await scaffold(template);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    // `extkit` is only the CLI binary name; the npm package is `extkitjs`.
    expect(pkg.devDependencies.extkitjs).toMatch(/^\^1\./);
    expect(pkg.devDependencies.extkit).toBeUndefined();
    expect(existsSync(join(dir, "extkit.config.ts"))).toBe(true);
  });

  test(`init ${template}: the config sets a manifest description`, async () => {
    const dir = await scaffold(template);
    const config = await readFile(join(dir, "extkit.config.ts"), "utf8");
    expect(config).toMatch(/description: "app: a browser extension built with extkit\."/);
  });

  test(`init ${template}: entrypoints never import the Node-only package root`, async () => {
    const dir = await scaffold(template);
    for (const file of await sourceFiles(join(dir, "entrypoints"))) {
      const text = await readFile(file, "utf8");
      // The root export pulls the CLI/build code into browser bundles; use #imports or extkitjs/client.
      expect(text, file).not.toMatch(/from\s+["']extkitjs["']/);
    }
  });
}

test("init solid-ts: lists the Babel TypeScript preset its .tsx entrypoint needs", async () => {
  const dir = await scaffold("solid-ts");
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  expect(pkg.dependencies["@babel/preset-typescript"]).toBeDefined();
});

test("init workflow: uses the real RPC API (named service, #imports)", async () => {
  const dir = await scaffold("workflow");
  const bg = await readFile(join(dir, "entrypoints", "background.ts"), "utf8");
  const popup = await readFile(join(dir, "entrypoints", "popup", "main.ts"), "utf8");
  expect(bg).toContain('registerRpcService("workflow"');
  expect(popup).toContain('createRpcClient("workflow")');
});

test("init: a fresh project builds for Safari and the audit finds no missing description", async () => {
  const dir = await scaffold("vanilla-ts");
  await buildExtension(dir, { browser: "safari" });
  const { findings } = await auditExtension(dir, { browser: "safari" });
  expect(findings.map((f) => f.code)).not.toContain("MISSING_DESCRIPTION");
  const manifest = JSON.parse(await readFile(join(dir, ".extension", "safari-mv3", "manifest.json"), "utf8"));
  expect(manifest.description).toBe("app: a browser extension built with extkit.");
});

test("init: package.json has scripts for the second browser and for every browser", async () => {
  const dir = await scaffold("vanilla-ts");
  const { scripts } = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  expect(scripts["dev:firefox"]).toBe("extkit dev --open -b firefox");
  expect(scripts["dev:all"]).toBe("extkit dev --open --all");
  expect(scripts["build:all"]).toBe("extkit build --all");
  expect(scripts["pack:all"]).toBe("extkit pack --all");
  expect(scripts.typecheck).toBe("bun check");
});

test("init: every template installs the chrome types as a dev dependency only", async () => {
  for (const template of TEMPLATES) {
    const dir = await scaffold(template);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.devDependencies["@types/chrome"]).toMatch(/^\^0\./);
    expect(pkg.dependencies?.["@types/chrome"]).toBeUndefined();
  }
});

test("init: a project that uses chrome.* typechecks once @types/chrome is installed", async () => {
  const dir = await scaffold("vanilla-ts");
  // A stand-in for @types/chrome, so the test needs no network.
  await Bun.write(join(dir, "node_modules", "@types", "chrome", "package.json"), JSON.stringify({ name: "@types/chrome", version: "0.0.0", types: "index.d.ts" }));
  await Bun.write(join(dir, "node_modules", "@types", "chrome", "index.d.ts"), "declare namespace chrome { namespace runtime { function getURL(path: string): string; } }\n");
  await Bun.write(join(dir, "entrypoints", "background.ts"), 'export default () => { chrome.runtime.getURL("a"); };\n');
  const { prepareProject } = await import("../src/project/prepare");
  await prepareProject(dir);
  const tsc = join(import.meta.dir, "..", "node_modules", "typescript", "bin", "tsc");
  const run = Bun.spawnSync([process.execPath, tsc, "--noEmit", "-p", dir], { stdout: "pipe", stderr: "pipe" });
  expect(run.stdout.toString() + run.stderr.toString()).not.toContain("Cannot find name 'chrome'");
  expect(run.exitCode).toBe(0);
});
