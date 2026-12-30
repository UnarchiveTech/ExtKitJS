// How `launchTestExtension` turns what a test passes to `openPage` into an address, and the options it takes.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchTestExtension } from "../src";
import { resolveExtensionPageUrl } from "../src/testing/runner";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function built(): Promise<string> {
  const out = await mkdtemp(join(tmpdir(), "extkit-pageurl-"));
  dirs.push(out);
  await Bun.write(join(out, "manifest.json"), JSON.stringify({ manifest_version: 3, action: { default_popup: "popup/index.html" }, options_ui: { page: "options.html" } }));
  await Bun.write(join(out, "popup/index.html"), "<!doctype html>");
  await Bun.write(join(out, "options.html"), "<!doctype html>");
  return out;
}

test("an address is opened as it is; a shorthand is looked up in the manifest; a path inside the extension is checked against the build", async () => {
  const out = await built();
  expect(resolveExtensionPageUrl("https://a.test/x", "chrome", "abc", undefined, out)).toBe("https://a.test/x");
  expect(resolveExtensionPageUrl("about:blank", "chrome", "abc", undefined, out)).toBe("about:blank");
  expect(resolveExtensionPageUrl("popup", "chrome", "abc", undefined, out)).toBe("chrome-extension://abc/popup/index.html");
  expect(resolveExtensionPageUrl("options", "firefox", "id", undefined, out, "uuid-1")).toBe("moz-extension://uuid-1/options.html");
  // A path inside the extension works with or without the leading slash, and was a blank page before.
  expect(resolveExtensionPageUrl("options.html", "chrome", "abc", undefined, out)).toBe("chrome-extension://abc/options.html");
  expect(resolveExtensionPageUrl("/popup/index.html", "chrome", "abc", undefined, out)).toBe("chrome-extension://abc/popup/index.html");
  // A query or a fragment stays in the address; only the file is checked.
  expect(resolveExtensionPageUrl("options.html#/settings", "chrome", "abc", undefined, out)).toBe("chrome-extension://abc/options.html#/settings");
  expect(resolveExtensionPageUrl("/popup/index.html?tab=2", "chrome", "abc", undefined, out)).toBe("chrome-extension://abc/popup/index.html?tab=2");
  // A name that is not in the build is an error that lists the pages there are, not a blank page.
  expect(() => resolveExtensionPageUrl("popup.html", "chrome", "abc", undefined, out)).toThrow("is not in the build");
  expect(() => resolveExtensionPageUrl("popup.html", "chrome", "abc", undefined, out)).toThrow("options.html, popup/index.html");
});

test("outDir must be a built extension", async () => {
  const empty = await mkdtemp(join(tmpdir(), "extkit-nomanifest-"));
  dirs.push(empty);
  await expect(launchTestExtension({ rootDir: empty, outDir: "nope" })).rejects.toThrow("has no manifest.json");
});

test("a launch that fails part-way leaves no copy of the build, profile or download folder behind", async () => {
  if (process.platform === "win32") return; // the stand-in browser is a shell script
  const { chmod, readdir } = await import("node:fs/promises");
  const leftovers = async () => (await readdir(tmpdir())).filter((n) => /^extkit-test-(build|profile|downloads)-/.test(n)).sort();
  const before = await leftovers();
  const out = await built();
  const fake = join(await mkdtemp(join(tmpdir(), "extkit-fakechrome-")), "chromium-fake");
  dirs.push(join(fake, ".."));
  await Bun.write(fake, "#!/bin/sh\nexit 1\n");
  await chmod(fake, 0o755);
  const saved = process.env.EXTKIT_CHROMIUM_BINARY;
  process.env.EXTKIT_CHROMIUM_BINARY = fake;
  try {
    await expect(launchTestExtension({ rootDir: out, outDir: ".", browser: "chrome" })).rejects.toThrow();
  } finally {
    if (saved === undefined) delete process.env.EXTKIT_CHROMIUM_BINARY;
    else process.env.EXTKIT_CHROMIUM_BINARY = saved;
  }
  // Nothing new is left (folders of other tests that were being removed meanwhile may go, so only new ones count).
  let extra: string[] = [];
  for (let i = 0; i < 20; i++) {
    extra = (await leftovers()).filter((n) => !before.includes(n));
    if (extra.length === 0) break;
    await Bun.sleep(100);
  }
  expect(extra).toEqual([]);
}, 30_000);
