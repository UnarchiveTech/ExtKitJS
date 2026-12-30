// Svelte 5 depends on state by reading it: `void count;` inside `$effect` is how an effect subscribes to `count`. Bun's
// TypeScript transpiler treats that statement as dead code, so the plugin has to turn dead code elimination off or the
// effect silently stops re-running.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sveltePlugin } from "../src/frameworks";

/** A stand-in for `svelte/compiler` that hands the plugin's TypeScript output straight back, so the test reads what the plugin produced. */
const FAKE_COMPILER = `
export const VERSION = "0.0.0-test";
export async function preprocess(source, preprocessor) {
  const m = /<script([^>]*)>([\\s\\S]*?)<\\/script>/.exec(source);
  if (!m) return { code: source };
  const attributes = Object.fromEntries([...m[1].matchAll(/(\\w+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
  const out = preprocessor.script({ content: m[2], attributes });
  return { code: out ? out.code : m[2] };
}
export function compile(source) { return { js: { code: source } }; }
export function compileModule(source) { return { js: { code: source } }; }
`;

async function load(file: string, source: string, filter: RegExp): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-svelte-effect-"));
  try {
    const compilerDir = join(root, "node_modules", "svelte");
    await mkdir(compilerDir, { recursive: true });
    await Bun.write(join(root, "package.json"), "{}");
    await Bun.write(join(compilerDir, "package.json"), JSON.stringify({ type: "module", exports: { "./compiler": "./compiler.js" } }));
    await Bun.write(join(compilerDir, "compiler.js"), FAKE_COMPILER);
    const path = join(root, file);
    await Bun.write(path, source);
    let callback: ((args: { path: string }) => Promise<{ contents: string }>) | undefined;
    sveltePlugin(root).setup({
      onResolve() {},
      onLoad(options: { filter: RegExp }, cb: typeof callback) {
        if (options.filter.toString() === filter.toString()) callback = cb;
      },
    } as never);
    return (await callback!({ path })).contents;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const EFFECT = `let options = $state({ open: false });
function run() {}
$effect(() => {
  void options;
  run();
});`;

test("a component keeps `void state;` inside $effect", async () => {
  const out = await load("Menu.svelte", `<script lang="ts">\n${EFFECT}\n</script>\n<p>hi</p>`, /\.svelte$/);
  expect(out).toContain("void options;");
});

test("a .svelte.ts module keeps it too", async () => {
  const out = await load("store.svelte.ts", `${EFFECT}\nexport const x: number = 1;`, /\.svelte\.(ts|js|mts|mjs)$/);
  expect(out).toContain("void options;");
  expect(out).not.toContain(": number"); // the types are still removed
});
