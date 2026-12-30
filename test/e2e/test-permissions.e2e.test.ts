/**
 * Real-browser check of `ext.permissions` from `launchTestExtension`, in Chrome and in Firefox. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const enabled = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

/** A permission that each browser lets the extension ask for later: Firefox does not allow "alarms" to be optional. */
const OPTIONAL = { chrome: ["alarms", "tabs"], firefox: ["bookmarks", "tabs"] } as const;

async function project(browser: "chrome" | "firefox"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-permissions-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "permissions-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({
      manifestVersion: 3,
      manifest: { name: "Permissions probe", version: "0.1.0", description: "Probe", permissions: ["storage"], optional_permissions: [...OPTIONAL[browser]], optional_host_permissions: ["https://example.com/*"] },
    }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  return root;
}

async function check(browser: "chrome" | "firefox") {
  const ext = await launchTestExtension({ rootDir: await project(browser), browser });
  try {
    const before = await ext.permissions.getAll();
    expect(before.permissions).toContain("storage");
    const optional = OPTIONAL[browser][0];
    expect(before.permissions).not.toContain(optional);
    expect(await ext.permissions.contains({ permissions: [optional] })).toBe(false);

    // An optional permission (in Chrome, one that has no warning) is granted from a test, then taken back.
    expect(await ext.permissions.grant({ permissions: [optional] })).toBe(true);
    expect(await ext.permissions.contains({ permissions: [optional] })).toBe(true);
    expect((await ext.permissions.getAll()).permissions).toContain(optional);
    expect(await ext.permissions.revoke({ permissions: [optional] })).toBe(true);
    expect(await ext.permissions.contains({ permissions: [optional] })).toBe(false);

    // A required permission cannot be revoked, in either browser.
    await expect(ext.permissions.revoke({ permissions: ["storage"] })).rejects.toThrow();
    return ext;
  } catch (err) {
    await ext.close();
    throw err;
  }
}

const chrome = enabled && findBrowserExecutable("chrome") ? test : test.skip;
const firefox = enabled && findBrowserExecutable("firefox") ? test : test.skip;

chrome("Chrome: ext.permissions grants a permission without a warning, revokes it, and says why a warning one cannot be granted", async () => {
  const ext = await check("chrome");
  try {
    // "tabs" has a warning: Chrome may ask the user, and a test cannot answer. What happens depends on the Chrome: the call stops
    // with an explanation, comes back declined, or is accepted. Whichever it is, the answer and the state agree.
    const outcome = await ext.permissions.grant({ permissions: ["tabs"] }, { timeoutMs: 2500 }).then(
      (granted) => ({ granted }),
      (err: Error) => ({ error: err.message }),
    );
    if ("error" in outcome) expect(outcome.error).toContain("waiting for the user to approve");
    expect(await ext.permissions.contains({ permissions: ["tabs"] })).toBe("granted" in outcome && outcome.granted === true);
    if ("granted" in outcome && outcome.granted) expect(await ext.permissions.revoke({ permissions: ["tabs"] })).toBe(true);
  } finally {
    await ext.close();
  }
}, 90_000);

firefox("Firefox: ext.permissions grants and revokes optional permissions, with no prompt", async () => {
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  let ext: Awaited<ReturnType<typeof check>> | undefined;
  try {
    ext = await check("firefox");
    // Firefox was started with its optional-permission prompt off, so a permission with a warning is granted too.
    expect(await ext.permissions.grant({ permissions: ["tabs"] })).toBe(true);
    expect(await ext.permissions.contains({ permissions: ["tabs"] })).toBe(true);
    expect(await ext.permissions.revoke({ permissions: ["tabs"] })).toBe(true);
  } finally {
    delete process.env.MOZ_HEADLESS;
    await ext?.close();
  }
}, 120_000);
