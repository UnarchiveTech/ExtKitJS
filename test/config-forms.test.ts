import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const config = join(import.meta.dir, "..", "src", "config.ts");

/** Loads the config in a fresh process (a config module is evaluated once per process). */
async function load(files: Record<string, string>): Promise<{ ok: boolean; out: string }> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-cfgforms-"));
  try {
    for (const [name, text] of Object.entries(files)) await Bun.write(join(dir, name), text);
    const script = `import { loadConfig } from ${JSON.stringify(config)};\ntry { const c = await loadConfig(${JSON.stringify(dir)}); console.log(JSON.stringify({ browser: c.browser, name: c.manifest.name })); } catch (e) { console.log("ERR " + e.message); }\n`;
    await Bun.write(join(dir, "run.ts"), script);
    const proc = Bun.spawn(["bun", join(dir, "run.ts")], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    return { ok: !out.startsWith("ERR"), out: out.trim() };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a config that exports a function, an async function, or lives in .cjs / .mts is used", async () => {
  expect((await load({ "extkit.config.ts": `export default () => ({ browser: "firefox", manifest: { name: "Fn" } });` })).out).toBe('{"browser":"firefox","name":"Fn"}');
  expect((await load({ "extkit.config.ts": `export default async () => ({ manifest: { name: "Async" } });` })).out).toContain('"name":"Async"');
  expect((await load({ "extkit.config.cjs": `module.exports = { manifest: { name: "Cjs" } };` })).out).toContain('"name":"Cjs"');
  expect((await load({ "extkit.config.mts": `export default { manifest: { name: "Mts" } };` })).out).toContain('"name":"Mts"');
}, 60_000);

test("a config that exports no object, or has a syntax error, says which file", async () => {
  const bad = await load({ "extkit.config.ts": `export default 42;` });
  expect(bad.out).toContain("extkit.config.ts must export a config object");
  const broken = await load({ "extkit.config.ts": `export default { manifest: ;` });
  expect(broken.ok).toBe(false);
  expect(broken.out).toContain("extkit.config.ts");
}, 60_000);
