import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension } from "../src";
import { runDoctor } from "../src/quality/doctor";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(config: string, background = "export default () => {};\n"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-all-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`);
  await Bun.write(join(dir, "entrypoints", "background.ts"), background);
  return dir;
}

const cli = join(import.meta.dir, "..", "src", "cli.ts");

test("build --all builds the project's targets, the same set pack --all uses", () => {
  return project(`targets: ["chrome-mv3", "edge-mv3"]`).then((dir) => {
    const run = Bun.spawnSync([process.execPath, "run", cli, "build", dir, "--all"], { stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode).toBe(0);
    expect(existsSync(join(dir, ".extension", "chrome-mv3", "manifest.json"))).toBe(true);
    expect(existsSync(join(dir, ".extension", "edge-mv3", "manifest.json"))).toBe(true);
    // Not the fixed list: firefox and safari were not asked for.
    expect(existsSync(join(dir, ".extension", "firefox-mv3"))).toBe(false);
    expect(existsSync(join(dir, ".extension", "safari-mv3"))).toBe(false);
  });
});

test("build --all with no targets still builds chrome, firefox and safari", async () => {
  const dir = await project("");
  const run = Bun.spawnSync([process.execPath, "run", cli, "build", dir, "--all"], { stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode).toBe(0);
  for (const b of ["chrome", "firefox", "safari"]) expect(existsSync(join(dir, ".extension", `${b}-mv3`, "manifest.json"))).toBe(true);
});

test("doctor and audit do not count the tabs hint as missing when host_permissions are declared", async () => {
  const tabs = "chrome.tabs.query({});\nexport default () => {};\n";
  const hosts = `manifest: { name: "P", version: "1.0.0", description: "A test extension.", host_permissions: ["https://example.com/*"] }`;
  const covered = await project(hosts, tabs);
  expect((await auditExtension(covered, {})).suggestedPermissions).not.toContain("tabs");
  const report = await runDoctor(covered);
  expect(report.checks.find((c) => c.name === "permissions")?.status).toBe("pass");
  // Without host permissions it is still reported, and --fix still knows about it.
  const bare = await project("", tabs);
  expect((await auditExtension(bare, {})).suggestedPermissions).toContain("tabs");
  expect((await runDoctor(bare)).checks.find((c) => c.name === "permissions")?.status).toBe("warn");
});
