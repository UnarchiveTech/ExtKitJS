import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension, buildExtension } from "../src";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function audit(manifestExtra: string, matches: string, browser: "firefox" | "chrome" = "firefox") {
  const root = await mkdtemp(join(tmpdir(), "extkit-ff-ports-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "d", ${manifestExtra} } };\n`);
  await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(join(root, "entrypoints", "page.content.ts"), `export default { matches: [${JSON.stringify(matches)}], main() {} };\n`);
  await buildExtension(root, { browser });
  return (await auditExtension(root, { browser })).findings.find((f) => f.code === "FIREFOX_MATCH_PATTERN_PORT");
}

test("firefox audit flags ports in content script matches and host permissions", async () => {
  const f = await audit(`host_permissions: ["https://api.example.com:8443/*"]`, "http://localhost:3000/*");
  expect(f?.level).toBe("warn");
  expect(f?.message).toContain("http://localhost:3000/*");
  expect(f?.message).toContain("https://api.example.com:8443/*");
  expect(f?.message).toContain("http://localhost/*");
});

test("no port finding for portless patterns, wildcards, all_urls, or other browsers", async () => {
  expect(await audit(`host_permissions: ["https://*.example.com/*", "<all_urls>"]`, "http://localhost/*")).toBeUndefined();
  expect(await audit(`host_permissions: ["*://*/*"]`, "https://example.com/path:80/*")).toBeUndefined();
  expect(await audit(`host_permissions: ["https://api.example.com:8443/*"]`, "http://localhost:3000/*", "chrome")).toBeUndefined();
});
