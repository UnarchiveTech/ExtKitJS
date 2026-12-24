import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import { contextFreeContentScriptCallees } from "../src/build/bundler-plugins";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

const calls = async (code: string) => (await contextFreeContentScriptCallees("x.content.ts", code)).length;

test("a main() with no parameters is context-free, in every function form", async () => {
  expect(await calls(`export default defineContentScript({ matches: ["*://*/*"], main() {} });`)).toBe(1);
  expect(await calls(`export default defineContentScript({ matches: ["*://*/*"], main: () => {} });`)).toBe(1);
  expect(await calls(`export default defineContentScript({ matches: ["*://*/*"], main: async function () {} });`)).toBe(1);
  expect(await calls(`export default defineContentScript({ matches: ["*://*/*"], "main"() {} });`)).toBe(1);
});

test("a main() that takes ctx, or is not a function written in place, keeps the context", async () => {
  expect(await calls(`export default defineContentScript({ matches: [], main(ctx) {} });`)).toBe(0);
  expect(await calls(`export default defineContentScript({ matches: [], main: async (ctx) => {} });`)).toBe(0);
  expect(await calls(`export default defineContentScript({ matches: [], main: run });`)).toBe(0);
  expect(await calls(`export default defineContentScript({ matches: [], ...shared });`)).toBe(0);
  expect(await calls(`export default defineContentScript(def);`)).toBe(0);
  expect(await calls(`export default defineBackground({ main() {} });`)).toBe(0);
  expect(await calls(`this is not valid code (((`)).toBe(0);
});

async function project(entries: Record<string, string>, config = "") {
  const root = await mkdtemp(join(tmpdir(), "extkit-ctx-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "extkit.config.ts"), `export default { ${config} manifest: { name: "C", version: "1.0.0", description: "d" } };\n`);
  await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
  for (const [name, text] of Object.entries(entries)) await Bun.write(join(root, "entrypoints", name), text);
  const out = join(root, ".extension", "chrome-mv3", "content-scripts");
  await buildExtension(root, { browser: "chrome" });
  return { path: out, read: (name: string) => Bun.file(join(out, name)).text() };
}

const noCtx = `import { defineContentScript } from "extkitjs/client";
export default defineContentScript({ matches: ["https://example.com/*"], main() { console.log("no ctx here"); } });
`;
const withCtx = `import { defineContentScript } from "wxt/utils/define-content-script";
export default defineContentScript({ matches: ["https://example.com/*"], main(ctx) { ctx.onInvalidated(() => console.log("bye")); } });
`;

test("a content script without ctx does not bundle the context helper; one with ctx still does", async () => {
  const { read } = await project({ "plain.content.ts": noCtx, "ctx.content.ts": withCtx });
  const plain = await read("plain.js");
  expect(plain).toContain("no ctx here");
  expect(plain).not.toContain("AbortController");
  expect(plain.length).toBeLessThan(600);
  const ctx = await read("ctx.js");
  expect(ctx).toContain("AbortController");
  expect(ctx.length).toBeGreaterThan(2000);
});

test("the context-free swap also works with the polyfill on, and with #imports", async () => {
  const viaImports = `import { defineContentScript } from "#imports";
export default defineContentScript({ matches: ["https://example.com/*"], main: () => { console.log("via imports"); } });
`;
  const { read } = await project({ "a.content.ts": viaImports }, "polyfill: true,");
  const text = await read("a.js");
  expect(text).toContain("via imports");
  expect(text).not.toContain("AbortController");
});

test("the swap still works when another script reaches the runtime through wxt/utils and uses ctx", async () => {
  const { read } = await project({ "plain.content.ts": noCtx, "ctx.content.ts": withCtx, "also.content.ts": noCtx.replace("no ctx here", "also") });
  for (const name of ["plain.js", "also.js"]) {
    const text = await read(name);
    expect(text, name).not.toContain("AbortController");
    expect(text.length, name).toBeLessThan(600);
  }
  expect(await read("ctx.js")).toContain("AbortController");
});

test("main() still runs once, with no argument, in a context-free script", async () => {
  const { path } = await project({ "run.content.ts": noCtx.replace(`console.log("no ctx here")`, `console.log("ran", arguments.length)`).replace("main() {", "main: function () {") });
  // The built script is an IIFE that runs when it is imported: record what it logs.
  const logs: unknown[][] = [];
  const original = console.log;
  console.log = (...a: unknown[]) => void logs.push(a);
  try {
    await import(`${path}/run.js?run=${Date.now()}`);
  } finally {
    console.log = original;
  }
  expect(logs).toEqual([["ran", 0]]);
});
