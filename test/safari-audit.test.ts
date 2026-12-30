import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension, buildExtension } from "../src";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function audit(manifestExtra: string, browser: "safari" | "chrome" = "safari", matches = "https://example.com/*") {
  const root = await mkdtemp(join(tmpdir(), "extkit-safari-audit-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "extkit.config.ts"), `export default { manifest: { name: "S", version: "1.0.0", ${manifestExtra} } };\n`);
  await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await Bun.write(join(root, "entrypoints", "page.content.ts"), `export default { matches: [${JSON.stringify(matches)}], main() {} };\n`);
  await buildExtension(root, { browser });
  return (await auditExtension(root, { browser })).findings;
}

const codes = (f: Array<{ code: string }>) => f.map((x) => x.code);

test("safari audit flags webRequestBlocking and identity as unsupported permissions (Apple compatibility guide)", async () => {
  const f = await audit(`permissions: ["webRequestBlocking", "identity", "storage"]`);
  const msgs = f.filter((x) => x.code === "SAFARI_UNSUPPORTED_PERMISSION").map((x) => x.message);
  expect(msgs.some((m) => m.includes('"webRequestBlocking"'))).toBe(true);
  expect(msgs.some((m) => m.includes('"identity"'))).toBe(true);
  expect(msgs.some((m) => m.includes('"storage"'))).toBe(false);
});

test("safari audit flags file: patterns, update_url and externally_connectable ids", async () => {
  const f = await audit(
    `host_permissions: ["file:///*", "https://a.example/*"], update_url: "https://example.com/update.xml", externally_connectable: { ids: ["abc"], matches: ["https://example.com/*"] }`,
    "safari",
    "file:///docs/*",
  );
  const file = f.find((x) => x.code === "SAFARI_FILE_SCHEME_IGNORED");
  expect(file?.message).toContain("file:///*");
  expect(file?.message).toContain("file:///docs/*");
  expect(file?.message).not.toContain("a.example");
  expect(codes(f)).toContain("SAFARI_UPDATE_URL");
  expect(codes(f)).toContain("SAFARI_EXTERNALLY_CONNECTABLE_IDS");
});

test("none of the Safari rules fire for plain manifests, matches-only externally_connectable, or other browsers", async () => {
  const clean = await audit(`permissions: ["storage"], externally_connectable: { ids: [], matches: ["https://example.com/*"] }`);
  const safariCodes = codes(clean).filter((c) => c.startsWith("SAFARI_"));
  expect(safariCodes).toEqual([]);

  const chrome = await audit(`permissions: ["identity"], host_permissions: ["file:///*"], update_url: "https://example.com/u.xml"`, "chrome");
  expect(codes(chrome).filter((c) => c.startsWith("SAFARI_"))).toEqual([]);
});

test("a manifest without a description is an error on Safari (it refuses to load) and a warning elsewhere", async () => {
  const f = await audit(`permissions: ["storage"]`);
  const safari = f.find((x) => x.code === "MISSING_DESCRIPTION");
  expect(safari?.level).toBe("error");
  expect(safari?.message).toContain("Safari refuses");

  const chrome = (await audit(`permissions: ["storage"]`, "chrome")).find((x) => x.code === "MISSING_DESCRIPTION");
  expect(chrome?.level).toBe("warn");
});

test("a real description, or a blank one, is judged on its text", async () => {
  expect(codes(await audit(`description: "Does a thing."`))).not.toContain("MISSING_DESCRIPTION");
  expect(codes(await audit(`description: "   "`))).toContain("MISSING_DESCRIPTION");
});
