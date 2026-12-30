// `extkit preview <folder>` serves a folder that already is a build as it is (it used to fail with "no entrypoints folder").
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const roots: string[] = [];
const procs: Array<ReturnType<typeof Bun.spawn>> = [];
afterAll(async () => {
  for (const p of procs) p.kill();
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
  const p = s.port!;
  s.stop(true);
  return p;
}

test("a built folder is served as it is, with the stand-in in its pages", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-preview-built-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "P", version: "1.0.0", description: "d" } }));
  await Bun.write(join(root, "entrypoints", "background.ts"), "console.log('bg');\n");
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><html><head><title>P</title></head><body>hi</body></html>\n`);
  const built = await buildExtension(root, { browser: "chrome" });

  const port = await freePort();
  const proc = Bun.spawn([process.execPath, CLI, "preview", built.outDir, "--fake-api", "--port", String(port)], { stdout: "pipe", stderr: "pipe" });
  procs.push(proc);
  let page = "";
  for (let i = 0; i < 100 && !page; i++) {
    page = await fetch(`http://127.0.0.1:${port}/popup/index.html`).then((r) => (r.ok ? r.text() : "")).catch(() => "");
    if (!page) await Bun.sleep(100);
  }
  expect(page).toContain('<head><script src="/__extkit_preview/api.js"></script>');
  expect((await fetch(`http://127.0.0.1:${port}/manifest.json`)).ok).toBe(true);
  proc.kill();
});

test("--background needs --fake-api, and a manifest without a background is refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-preview-built-"));
  roots.push(root);
  await Bun.write(join(root, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "NoBg", version: "1.0.0" }));
  const run = async (...flags: string[]) => {
    const p = Bun.spawn([process.execPath, CLI, "preview", root, ...flags, "--port", String(await freePort())], { stdout: "pipe", stderr: "pipe" });
    procs.push(p);
    const code = await p.exited;
    return { code, err: await new Response(p.stderr).text() };
  };
  const alone = await run("--background");
  expect(alone.code).toBe(2);
  expect(alone.err).toContain("only apply with --fake-api");
  const none = await run("--fake-api", "--background");
  expect(none.code).toBe(2);
  expect(none.err).toContain("no background script to run");
});
