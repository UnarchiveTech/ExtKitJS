import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storesWithCredentials } from "../src/cli/commands/publish";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const CHROME = { CWS_EXTENSION_ID: "a", CWS_CLIENT_ID: "b", CWS_CLIENT_SECRET: "c", CWS_REFRESH_TOKEN: "d" };
const AMO = { AMO_ADDON_ID: "a", AMO_JWT_ISSUER: "b", AMO_JWT_SECRET: "c" };
const EDGE = { EDGE_PRODUCT_ID: "a", EDGE_CLIENT_ID: "b", EDGE_API_KEY: "c" };

test("--all uploads to the stores whose credentials are all set, and only those", () => {
  expect(storesWithCredentials({})).toEqual([]);
  expect(storesWithCredentials({ ...CHROME, ...AMO, ...EDGE })).toEqual(["chrome", "firefox", "edge"]);
  expect(storesWithCredentials({ ...AMO })).toEqual(["firefox"]);
  // One missing variable means the store is not ready.
  expect(storesWithCredentials({ ...CHROME, CWS_REFRESH_TOKEN: "" })).toEqual([]);
});

async function project(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-publish-many-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." } };\n`);
  await Bun.write(join(dir, "entrypoints", "background.ts"), "export default () => {};\n");
  return dir;
}

async function cli(env: Record<string, string>, ...args: string[]) {
  const proc = Bun.spawn([process.execPath, "run", join(import.meta.dir, "..", "src", "cli.ts"), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, CWS_EXTENSION_ID: "", AMO_ADDON_ID: "", EDGE_PRODUCT_ID: "", ...env },
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

test("--targets runs each store in turn; a store that cannot publish does not stop the rest, and the exit code is 1", async () => {
  const dir = await project();
  // Firefox has no credentials, so it fails; Chrome and Edge have them and validate in a dry run.
  const run = await cli({ ...CHROME, ...EDGE }, "publish", dir, "--targets", "chrome,firefox,edge", "--dry-run");
  const summary = JSON.parse(run.out.slice(run.out.lastIndexOf('{\n  "ok"')));
  expect(summary.stores.firefox.ok).toBe(false);
  expect(summary.stores.firefox.error).toContain("AMO");
  expect(summary.stores.chrome.ok).toBe(true);
  expect(summary.stores.edge.ok).toBe(true);
  expect(run.code).toBe(1);
}, 60000);

test("--all with no credentials, an unknown store and --zip with several stores are usage errors", async () => {
  const dir = await project();
  const none = await cli({}, "publish", dir, "--all", "--dry-run");
  expect(none.code).toBe(2);
  expect(none.err).toContain("No store has its credentials set");
  const safari = await cli({}, "publish", dir, "--targets", "chrome,safari", "--dry-run");
  expect(safari.code).toBe(2);
  expect(safari.err).toContain("Cannot publish to safari");
  const zip = await cli({}, "publish", dir, "--targets", "chrome,edge", "--zip", "x.zip");
  expect(zip.code).toBe(2);
  expect(zip.err).toContain("--zip names one package");
}, 60000);
