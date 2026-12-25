import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";
import { defaultGeckoSlug } from "../src/build/manifest";

test("the default add-on id never comes out empty or shared by every localized extension", () => {
  expect(defaultGeckoSlug("My Cool Tool", "/p/x")).toBe("my-cool-tool");
  expect(defaultGeckoSlug("__MSG_appName__", "/work/Todo App")).toBe("todo-app");
  expect(defaultGeckoSlug("日本語拡張", "/work/nihongo")).toBe("nihongo");
  expect(defaultGeckoSlug("日本語", "/")).toBe("extension");
});

async function firefoxManifest(manifest: Record<string, unknown>): Promise<Record<string, any>> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-gecko-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "g", version: "1.0.0" }));
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: ${JSON.stringify({ name: "G", version: "1.0.0", description: "d", ...manifest })} };\n`);
    await Bun.write(join(dir, "entrypoints/background.ts"), "export default { main() {} };\n");
    const built = await buildExtension(dir, { browser: "firefox", manifestVersion: 3 });
    return (await Bun.file(built.manifestPath).json()) as Record<string, any>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("adding data_collection_permissions keeps the default id and minimum version", async () => {
  const m = await firefoxManifest({ browser_specific_settings: { gecko: { data_collection_permissions: { required: ["none"] } } } });
  expect(m.browser_specific_settings.gecko.id).toMatch(/@extkit\.local$/);
  expect(m.browser_specific_settings.gecko.strict_min_version).toBe("128.0");
  expect(m.browser_specific_settings.gecko.data_collection_permissions).toEqual({ required: ["none"] });
});

test("an id and minimum version set by the project win over the defaults", async () => {
  const m = await firefoxManifest({ browser_specific_settings: { gecko: { id: "me@example.com", strict_min_version: "140.0" } } });
  expect(m.browser_specific_settings.gecko).toEqual({ id: "me@example.com", strict_min_version: "140.0" });
});

test("Manifest V2: a browser_action set in the config keeps the generated popup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-mv2-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "g", version: "1.0.0" }));
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "G", version: "1.0.0", description: "d", browser_action: { default_title: "Hello" } } };\n`);
    await Bun.write(join(dir, "entrypoints/popup.html"), `<!doctype html><html><body>hi</body></html>`);
    const built = await buildExtension(dir, { browser: "chrome", manifestVersion: 2 });
    const m = (await Bun.file(built.manifestPath).json()) as Record<string, any>;
    expect(m.browser_action.default_title).toBe("Hello");
    expect(typeof m.browser_action.default_popup).toBe("string");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("package versions become valid browser versions", async () => {
  const { manifestVersionFrom } = await import("../src/build/manifest");
  expect(manifestVersionFrom("1.2.3")).toBe("1.2.3");
  expect(manifestVersionFrom("v1.2.3")).toBe("1.2.3");
  expect(manifestVersionFrom("1.0.0-canary.3")).toBe("1.0.0");
  expect(manifestVersionFrom("70000.0.0")).toBe("0.1.0");
  expect(manifestVersionFrom("latest")).toBe("0.1.0");
  expect(manifestVersionFrom(undefined)).toBe("0.1.0");
});

test("a content script named with dots keeps its whole name", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-dots-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "d", version: "1.0.0" }));
    await Bun.write(join(dir, "entrypoints/my.site.content.ts"), `export default { matches: ["https://a.com/*"], main() {} };\n`);
    const built = await buildExtension(dir, { browser: "chrome", manifestVersion: 3 });
    expect(built.entrypoints.map((e) => e.name)).toContain("my.site");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
