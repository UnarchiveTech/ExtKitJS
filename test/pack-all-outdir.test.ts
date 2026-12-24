import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { auditExtension } from "../src";
import { loadConfig } from "../src/config";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(config: string, background = "export default () => {};\n"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-packall-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`);
  await Bun.write(join(dir, "entrypoints", "background.ts"), background);
  return dir;
}

test("outDirTemplate with a leading dist/ does not nest dist twice", async () => {
  const dir = await project(`outDirTemplate: "dist/{{browser}}-mv{{manifestVersion}}"`);
  const cfg = await loadConfig(dir, { browser: "chrome" });
  expect(cfg.outDir).toBe(join(dir, ".extension", "chrome-mv3"));
  const plain = await project(`outDirTemplate: "{{browser}}-x"`);
  expect((await loadConfig(plain, { browser: "firefox" })).outDir).toBe(join(plain, ".extension", "firefox-x"));
});

test("the tabs permission hint is only info when host_permissions are declared", async () => {
  const tabs = "chrome.tabs.query({});\nexport default () => {};\n";
  const bare = await project("", tabs);
  const none = await auditExtension(bare, {});
  expect(none.findings.find((f) => f.code === "MAYBE_MISSING_PERMISSION")?.level).toBe("warn");
  const withHosts = await project(`manifest: { name: "P", version: "1.0.0", description: "A test extension.", host_permissions: ["https://example.com/*"] }`, tabs);
  const some = await auditExtension(withHosts, {});
  expect(some.findings.find((f) => f.code === "MAYBE_MISSING_PERMISSION")?.level).toBe("info");
});

test("extkit pack --all prints a shared finding once and says why Safari is skipped", async () => {
  const dir = await project(`targets: ["chrome-mv3", "firefox-mv3", "safari-mv3"]`, "chrome.tabs.query({});\nexport default () => {};\n");
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const proc = Bun.spawnSync([process.execPath, "run", cli, "pack", dir, "--all"], { stdout: "pipe", stderr: "pipe" });
  const out = proc.stdout.toString() + proc.stderr.toString();
  expect(proc.exitCode).toBe(0);
  expect(out.match(/MAYBE_MISSING_PERMISSION/g)?.length).toBe(1);
  expect(out).toContain("skipping safari-mv3");
  expect(out).toContain("extkit safari");
});

test("extkit pack --all zips every browser in targets", async () => {
  const dir = await project(`targets: ["chrome-mv3", "firefox-mv3"]`);
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const proc = Bun.spawnSync([process.execPath, "run", cli, "pack", dir, "--all"], { stdout: "pipe", stderr: "pipe" });
  expect(proc.exitCode).toBe(0);
  expect(existsSync(join(dir, ".extension", "chrome-mv3.zip"))).toBe(true);
  expect(existsSync(join(dir, ".extension", "firefox-mv3.xpi")) || existsSync(join(dir, ".extension", "firefox-mv3.zip"))).toBe(true);
  const bad = Bun.spawnSync([process.execPath, "run", cli, "pack", dir, "--all", "--zip", join(dir, "x.zip")], { stdout: "pipe", stderr: "pipe" });
  expect(bad.exitCode).toBe(2);
});
