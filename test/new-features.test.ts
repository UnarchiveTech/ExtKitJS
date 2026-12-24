import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  buildExtension,
  createAnalytics,
  generateStorePublishWorkflow,
  prepareProject,
} from "../src/index";
import { copyStaticAssets } from "../src/build/assets";
import { i18n } from "../src/runtime/i18n";

const tmpRoots: string[] = [];
function makeTmp(name: string): string {
  const dir = join(import.meta.dir, `.tmp-${name}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  tmpRoots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tmpRoots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createAnalytics dispatches GA4, PostHog, Umami, Moderok, and respects setEnabled(false)", async () => {
  const calls: Array<{ url: string; body: any }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body || "{}")) });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const client = createAnalytics({
    fetch: fakeFetch,
    providers: [
      { provider: "ga4", measurementId: "G-TEST", apiSecret: "sec" },
      { provider: "posthog", apiKey: "phc_test" },
      { provider: "umami", websiteId: "um-1" },
      { provider: "moderok", projectId: "mod-1", apiKey: "mk" },
    ],
  });

  await client.identify("user_42", { plan: "pro" });
  await client.track("popup_opened", { tabCount: 3 });
  expect(calls.length).toBe(8);
  expect(calls.some((c) => c.url.includes("google-analytics.com/mp/collect"))).toBe(true);
  expect(calls.some((c) => c.url.includes("us.i.posthog.com/capture/"))).toBe(true);
  expect(calls.some((c) => c.url.includes("cloud.umami.is/api/send"))).toBe(true);
  expect(calls.some((c) => c.url.includes("api.moderok.com/v1/events"))).toBe(true);

  client.setEnabled(false);
  await client.track("ignored_event");
  expect(calls.length).toBe(8);
});

test("YAML locales compile to _locales/*/messages.json and i18n.t resolves ICU pluralization", async () => {
  const root = makeTmp("yaml-i18n");
  mkdirSync(join(root, "entrypoints"), { recursive: true });
  mkdirSync(join(root, "locales"), { recursive: true });
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default () => {};\n`);
  await Bun.write(
    join(root, "locales", "en.yml"),
    `appName: YAML Demo\nitems:\n  zero: No items\n  one: "1 item"\n  other: "# items"\n`,
  );

  const outDir = join(root, "dist");
  await copyStaticAssets(root, outDir, root);
  const compiled = (await Bun.file(join(outDir, "_locales", "en", "messages.json")).json()) as Record<
    string,
    { message: string }
  >;
  expect(compiled.appName?.message).toBe("YAML Demo");
  expect(compiled.items?.message).toContain("plural");

  i18n.registerMessages("en", { items: compiled.items!.message });
  expect(i18n.t("items", 0)).toBe("No items");
  expect(i18n.t("items", 1)).toBe("1 item");
  expect(i18n.t("items", 5)).toBe("5 items");

  const prep = await prepareProject(root);
  const dts = await Bun.file(prep.importsDtsPath).text();
  expect(dts).toContain('"items"');
  expect(dts).toContain('declare module "#analytics"');
});

test("devReloadPort emits state-preserving HMR runtime in extkit-reload.js", async () => {
  const root = makeTmp("hmr-page");
  mkdirSync(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "entrypoints", "popup.html"), `<!doctype html><html><body><div id="app"></div></body></html>`);
  const res = await buildExtension(root, { devReloadPort: 41234 });
  const reloadJs = await Bun.file(join(res.outDir, "extkit-reload.js")).text();
  expect(reloadJs).toContain("__extkitHmr");
  expect(reloadJs).toContain("sessionStorage.setItem");
  expect(reloadJs).toContain("page-hmr");
});

test("generateStorePublishWorkflow generates BPP-style multi-store GitHub Action", async () => {
  const root = makeTmp("bpp-wf");
  const wf = await generateStorePublishWorkflow({ rootDir: root, write: true });
  expect(wf.written).toBe(true);
  expect(existsSync(wf.path)).toBe(true);
  expect(wf.yaml).toContain("bunx extkit publish --target chrome --poll");
  expect(wf.yaml).toContain("bunx extkit publish --target firefox");
  expect(wf.yaml).toContain("bunx extkit publish --target edge --poll");
  expect(wf.yaml).toMatch(/actions\/upload-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
});

test("splitShadowRootCss converts rem units to fixed px when remBasePx is set", async () => {
  const { splitShadowRootCss } = await import("../src/runtime/css");
  const res = splitShadowRootCss(`.btn { padding: 0.5rem 1rem; font-size: 0.875rem; }`, { remBasePx: 16 });
  expect(res.shadowCss).toContain("padding: 8px 16px;");
  expect(res.shadowCss).toContain("font-size: 14px;");
});

test("manifest strips use_dynamic_url from web_accessible_resources on Firefox and MV2", async () => {
  const root = makeTmp("war-dynamic-url");
  mkdirSync(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default () => {};\n`);
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "WAR Test", version: "1.0.0", web_accessible_resources: [{ resources: ["assets/*"], matches: ["<all_urls>"], use_dynamic_url: true }] } };\n`,
  );
  const chromeRes = await buildExtension(root, { browser: "chrome", manifestVersion: 3 });
  const chromeManifest = (await Bun.file(chromeRes.manifestPath).json()) as any;
  expect(chromeManifest.web_accessible_resources[0].use_dynamic_url).toBe(true);
  const firefoxRes = await buildExtension(root, { browser: "firefox", manifestVersion: 3 });
  const firefoxManifest = (await Bun.file(firefoxRes.manifestPath).json()) as any;
  expect(firefoxManifest.web_accessible_resources[0].use_dynamic_url).toBeUndefined();
});
