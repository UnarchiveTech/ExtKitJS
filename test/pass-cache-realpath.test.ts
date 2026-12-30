// A save is matched to the files a page imports by real path, so a project reached through a link (/var -> /private/var on macOS) still rebuilds.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";
import type { BuildSessionCache } from "../src/build";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test("a saved file reached through a link to the project is found among the page's imports", async () => {
  const real = await realpath(await mkdtemp(join(tmpdir(), "extkit-realpath-")));
  dirs.push(real);
  const w = (p: string, t: string) => Bun.write(join(real, p), t);
  await w("package.json", `{"name":"x","version":"1.0.0"}`);
  await w("extkit.config.ts", `export default { manifest: { name: "X", version: "1.0.0", description: "d" } };\n`);
  await w("entrypoints/popup/index.html", `<!doctype html><script type="module" src="./main.ts"></script>\n`);
  await w("entrypoints/popup/main.ts", `import { v } from "./value"; document.body.textContent = v;\n`);
  await w("entrypoints/popup/value.ts", `export const v = "one";\n`);
  const link = join(await mkdtemp(join(tmpdir(), "extkit-link-")), "project");
  dirs.push(join(link, ".."));
  await symlink(real, link);
  const cache: BuildSessionCache = { entrypointsByDir: new Map(), tailwindPlugins: new Map(), autoFrameworks: new Map() };
  const first = await buildExtension(link, { sessionCache: cache, mode: "development", devReloadPort: 1 });
  await w("entrypoints/popup/value.ts", `export const v = "two-changed";\n`);
  const second = await buildExtension(link, { sessionCache: cache, mode: "development", devReloadPort: 1, changedFiles: [join(link, "entrypoints/popup/value.ts")] });
  const text = (await Array.fromAsync(new Bun.Glob("**/*.js").scan({ cwd: second.outDir })));
  const all = (await Promise.all(text.map((f) => Bun.file(join(second.outDir, f)).text()))).join("");
  expect(first.outDir).toBeTruthy();
  expect(all).toContain("two-changed");
}, 30_000);
