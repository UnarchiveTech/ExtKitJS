import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sveltePlugin } from "../src/frameworks";

test("Svelte cache does not reuse output from an older compiler or plugin", async () => {
  const root = await mkdtemp(join(tmpdir(), "bunext-svelte-cache-"));
  try {
    const compilerDir = join(root, "node_modules", "svelte");
    const cacheDir = join(root, ".bunext", "cache", "svelte");
    await mkdir(compilerDir, { recursive: true });
    await mkdir(cacheDir, { recursive: true });
    await Bun.write(join(root, "package.json"), "{}");
    await Bun.write(join(compilerDir, "package.json"), JSON.stringify({ type: "module", exports: { "./compiler": "./compiler.js" } }));
    await Bun.write(join(compilerDir, "compiler.js"), 'export const VERSION = "9.8.7"; export function compile() { return { js: { code: "export default 42;" } }; }');
    const path = join(root, "Component.svelte");
    const source = "<p>hello</p>";
    await Bun.write(path, source);
    const oldKey = `${Bun.hash(path).toString(36)}-${Bun.hash(source).toString(36)}`;
    await Bun.write(join(cacheDir, `${oldKey}.json`), JSON.stringify({ js: "export default 0;" }));
    let load: ((args: { path: string }) => Promise<{ contents: string }>) | undefined;
    sveltePlugin(root).setup({
      onResolve() {},
      onLoad(options: { filter: RegExp }, callback: typeof load) {
        if (options.filter.toString() === /\.svelte$/.toString()) load = callback;
      },
    } as any);
    expect(load).toBeDefined();
    expect((await load!({ path })).contents).toBe("export default 42;");
    const revision = `svelte-plugin-v2:9.8.7:${Bun.version}`;
    const newKey = `${oldKey}-${Bun.hash(revision).toString(36)}`;
    expect(existsSync(join(cacheDir, `${newKey}.json`))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
