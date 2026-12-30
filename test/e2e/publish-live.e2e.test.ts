/**
 * Uploads a tiny extension to the real stores, using test items that belong to the project (nothing here is mocked).
 * Skipped unless EXTKIT_E2E_STORES=1 and that store's credentials are set, so a normal run and every pull request skip it;
 * the manual workflow .github/workflows/store-sandbox.yml sets them from repository secrets.
 *
 *   Chrome  CWS_EXTENSION_ID CWS_CLIENT_ID CWS_CLIENT_SECRET CWS_REFRESH_TOKEN   (a private test item; goes to trusted testers only)
 *   Firefox AMO_ADDON_ID AMO_JWT_ISSUER AMO_JWT_SECRET                          (an unlisted test add-on; AMO signs it, nothing is listed)
 *   Edge    EDGE_PRODUCT_ID EDGE_CLIENT_ID EDGE_API_KEY and EXTKIT_E2E_EDGE_SUBMIT=1
 *           (Edge has no private channel: submitting sends the product to review, so use a throwaway product and say so)
 *
 * Each run gets a new, increasing version number (days since 2026-01-01, then minute of the day).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../../src";
import { zipDirectory } from "../../src/publish/pack";
import { publishExtension } from "../../src/publish";

const enabled = process.env.EXTKIT_E2E_STORES === "1";
const env = (...names: string[]) => names.every((n) => !!process.env[n]);
const e = (name: string) => process.env[name] ?? "";

const now = new Date();
const VERSION = `0.${Math.floor((now.getTime() - Date.UTC(2026, 0, 1)) / 86_400_000)}.${now.getUTCHours() * 60 + now.getUTCMinutes()}`;
const created: string[] = [];
let root = "";

async function archive(browser: "chrome" | "firefox", ext: string): Promise<string> {
  const built = await buildExtension(root, { browser });
  return zipDirectory(built.outDir, join(root, `live-${browser}.${ext}`));
}

beforeAll(async () => {
  if (!enabled) return;
  root = await mkdtemp(join(tmpdir(), "extkit-live-"));
  created.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "extkit-store-sandbox", version: VERSION }));
  await Bun.write(
    join(root, "extkit.config.jsonc"),
    JSON.stringify({
      manifest: {
        name: "ExtKit store sandbox",
        version: VERSION,
        description: "A throwaway build used to test publishing from ExtKitJS.",
        browser_specific_settings: process.env.AMO_ADDON_ID ? { gecko: { id: process.env.AMO_ADDON_ID } } : undefined,
      },
    }),
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), "console.log(\"extkit store sandbox\");\n");
});

afterAll(async () => {
  await Promise.all(created.map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
});

const chrome = enabled && env("CWS_EXTENSION_ID", "CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN") ? test : test.skip;
const firefox = enabled && env("AMO_ADDON_ID", "AMO_JWT_ISSUER", "AMO_JWT_SECRET") ? test : test.skip;
const edge = enabled && env("EDGE_PRODUCT_ID", "EDGE_CLIENT_ID", "EDGE_API_KEY") && process.env.EXTKIT_E2E_EDGE_SUBMIT === "1" ? test : test.skip;

chrome("chrome web store: upload and publish to trusted testers", async () => {
  const result = await publishExtension({
    target: "chrome",
    archivePath: await archive("chrome", "zip"),
    channel: "unlisted",
    chrome: { extensionId: e("CWS_EXTENSION_ID"), clientId: e("CWS_CLIENT_ID"), clientSecret: e("CWS_CLIENT_SECRET"), refreshToken: e("CWS_REFRESH_TOKEN") },
  });
  expect(["published", "in_review"], result.message).toContain(result.status);
}, 120_000);

firefox("firefox AMO: upload, wait for validation, create an unlisted version", async () => {
  const result = await publishExtension({
    target: "firefox",
    archivePath: await archive("firefox", "xpi"),
    channel: "unlisted",
    poll: true,
    pollTimeoutMs: 180_000,
    firefox: { addonId: e("AMO_ADDON_ID"), jwtIssuer: e("AMO_JWT_ISSUER"), jwtSecret: e("AMO_JWT_SECRET") },
  });
  expect(["published", "in_review", "uploaded"], result.message).toContain(result.status);
}, 240_000);

edge("edge add-ons: upload the package and submit it", async () => {
  const result = await publishExtension({
    target: "edge",
    archivePath: await archive("chrome", "zip"),
    poll: true,
    pollTimeoutMs: 180_000,
    edge: { productId: e("EDGE_PRODUCT_ID"), clientId: e("EDGE_CLIENT_ID"), apiKey: e("EDGE_API_KEY") },
  });
  expect(["published", "in_review", "uploaded"], result.message).toContain(result.status);
}, 240_000);
