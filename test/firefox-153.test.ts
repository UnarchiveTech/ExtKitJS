import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension, buildExtension, initProject } from "../src";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function project(manifest: string, contentMatches = "https://example.com/*") {
  const root = await mkdtemp(join(tmpdir(), "extkit-ff153-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "FF", version: "1.0.0", ${manifest} } };\n`,
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(
    join(root, "entrypoints", "page.content.ts"),
    `export default { matches: [${JSON.stringify(contentMatches)}], main() {} };\n`,
  );
  return root;
}

async function findings(root: string, browser: "firefox" | "chrome") {
  await buildExtension(root, { browser });
  return (await auditExtension(root, { browser })).findings;
}

test("firefox audit flags file:// patterns in host permissions and content scripts (Firefox 153 permission split)", async () => {
  const root = await project(`host_permissions: ["file:///*", "https://a.example/*"]`, "file:///docs/*");
  const f = (await findings(root, "firefox")).find((x) => x.code === "FIREFOX_FILE_ACCESS");
  expect(f?.level).toBe("warn");
  expect(f?.message).toContain("file:///*");
  expect(f?.message).toContain("file:///docs/*");
  expect(f?.message).toContain("isAllowedFileSchemeAccess");
  expect(f?.message).not.toContain("a.example");
});

test("no file access finding for ordinary web patterns, <all_urls>, or other browsers", async () => {
  const web = await project(`host_permissions: ["https://a.example/*", "<all_urls>"]`);
  expect((await findings(web, "firefox")).some((x) => x.code === "FIREFOX_FILE_ACCESS")).toBe(false);

  const withFile = await project(`host_permissions: ["file:///*"]`);
  expect((await findings(withFile, "chrome")).some((x) => x.code === "FIREFOX_FILE_ACCESS")).toBe(false);
});

test("init templates add the build-for-amo script AMO's source review looks for", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-init-amo-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  expect(pkg.scripts["build-for-amo"]).toBe("extkit build -b firefox");
});

test("firefox audit warns that userScripts is optional-only; other browsers and optional_permissions stay quiet", async () => {
  const flagged = await project(`permissions: ["storage", "userScripts"]`);
  const f = (await findings(flagged, "firefox")).find((x) => x.code === "FIREFOX_USERSCRIPTS_OPTIONAL");
  expect(f?.level).toBe("warn");
  expect(f?.message).toContain("optional_permissions");

  expect((await findings(await project(`permissions: ["userScripts"]`), "chrome")).some((x) => x.code === "FIREFOX_USERSCRIPTS_OPTIONAL")).toBe(false);
  expect((await findings(await project(`permissions: ["storage"], optional_permissions: ["userScripts"]`), "firefox")).some((x) => x.code === "FIREFOX_USERSCRIPTS_OPTIONAL")).toBe(false);
});

test("executeUserScript passes documentIds and worldId through and resolves per-frame results or errors", async () => {
  const { executeUserScript } = await import("../src");
  const prev = (globalThis as Record<string, unknown>)["browser"];
  let seen: unknown;
  (globalThis as Record<string, unknown>)["browser"] = {
    userScripts: {
      async execute(opts: unknown) {
        seen = opts;
        return [{ documentId: "d1", frameId: 0, result: "2" }, { documentId: "d2", frameId: 3, error: "boom" }];
      },
    },
  };
  try {
    const out = await executeUserScript({ target: { tabId: 5, documentIds: ["d1", "d2"] }, js: [{ code: "1+1" }], worldId: "mine" });
    expect(seen).toEqual({ target: { tabId: 5, documentIds: ["d1", "d2"] }, js: [{ code: "1+1" }], worldId: "mine" });
    expect(out[0]?.result).toBe("2");
    expect(out[1]?.error).toBe("boom");
  } finally {
    (globalThis as Record<string, unknown>)["browser"] = prev;
  }
});

test("compat check: offscreen on Safari is a version warning (27.3+), not an error", async () => {
  const { checkAdapterCompatibility } = await import("../src");
  const root = await project(`permissions: ["storage", "offscreen"]`);
  await buildExtension(root, { browser: "safari" });
  const report = await checkAdapterCompatibility(root, { target: "safari" });
  const note = report.findings.find((x) => x.code === "API_OFFSCREEN_SAFARI");
  expect(note?.level).toBe("warn");
  expect(note?.message).toContain("27.3");
});

test("audit sees browser.publicSuffix usage and asks for the publicSuffix permission (Firefox 153)", async () => {
  const withoutPerm = await project(`permissions: ["storage"]`);
  await Bun.write(
    join(withoutPerm, "entrypoints", "background.ts"),
    `export default defineBackground(() => { console.log(browser.publicSuffix.getDomain("a.example.co.uk")); });\n`,
  );
  // The build refuses to continue without the permission, and says which one.
  const refused = await buildExtension(withoutPerm, { browser: "firefox" }).then(() => "", (e: Error) => e.message);
  expect(refused).toContain("MISSING_PERMISSION");
  expect(refused).toContain('"publicSuffix"');
  const missing = await auditExtension(withoutPerm, { browser: "firefox" });
  expect(missing.detectedApis).toContain("publicSuffix");
  expect(missing.suggestedPermissions).toContain("publicSuffix");

  const withPerm = await project(`permissions: ["storage", "publicSuffix"]`);
  await Bun.write(
    join(withPerm, "entrypoints", "background.ts"),
    `export default defineBackground(() => { console.log(browser.publicSuffix.isKnownSuffix("co.uk")); });\n`,
  );
  await buildExtension(withPerm, { browser: "firefox" });
  const ok = await auditExtension(withPerm, { browser: "firefox" });
  expect(ok.suggestedPermissions).not.toContain("publicSuffix");
  expect(ok.unusedDeclaredPermissions).not.toContain("publicSuffix");
});
