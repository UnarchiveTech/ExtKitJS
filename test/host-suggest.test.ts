import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension } from "../src/quality";
import { anyHostPatternCovers, hostPatternCovers } from "../src/quality/host-match";
import { analyzeApiUsage } from "../src/quality/permission-usage";

describe("hostPatternCovers", () => {
  const yes = (p: string, u: string) => expect(hostPatternCovers(p, u), `${p} should cover ${u}`).toBe(true);
  const no = (p: string, u: string) => expect(hostPatternCovers(p, u), `${p} should not cover ${u}`).toBe(false);

  test("exact host, any path", () => {
    yes("https://api.example.com/*", "https://api.example.com/v1/x?y=1");
    no("https://api.example.com/*", "http://api.example.com/v1");
    no("https://api.example.com/*", "https://other.example.com/v1");
  });
  test("wildcard subdomain covers the bare domain and any depth, but not a look-alike", () => {
    yes("https://*.example.com/*", "https://example.com/");
    yes("https://*.example.com/*", "https://a.b.example.com/x");
    no("https://*.example.com/*", "https://notexample.com/");
    no("https://*.example.com/*", "https://example.com.evil.io/");
  });
  test("scheme wildcard means http and https, <all_urls> and * hosts cover everything web", () => {
    yes("*://api.example.com/*", "http://api.example.com/");
    yes("*://api.example.com/*", "https://api.example.com/");
    yes("<all_urls>", "https://anything.io/x");
    yes("https://*/*", "https://anything.io/x");
    no("https://*/*", "http://anything.io/x");
  });
  test("a path-limited pattern covers only that path", () => {
    yes("https://api.example.com/v1/*", "https://api.example.com/v1/users");
    no("https://api.example.com/v1/*", "https://api.example.com/v2/users");
  });
  test("nonsense covers nothing", () => {
    no("example.com", "https://example.com/");
    no("https://example.com/*", "not a url");
    expect(anyHostPatternCovers([], "https://a.com/")).toBe(false);
    expect(anyHostPatternCovers(["https://b.com/*", "https://a.com/*"], "https://a.com/x")).toBe(true);
  });
});

describe("literal fetch addresses", () => {
  const urls = (code: string) => analyzeApiUsage("a.ts", code).fetches.map((f) => f.url);
  test("strings, plain templates, and templates that start with a full host", () => {
    expect(urls(`fetch("https://a.com/x"); globalThis.fetch("http://b.com/"); self.fetch(\`https://c.com/v1/\${id}\`); fetch(\`https://d.com\`);`)).toEqual([
      "https://a.com/x", "http://b.com/", "https://c.com/v1/", "https://d.com",
    ]);
  });
  test("relative, runtime-built or unrelated addresses are not reported", () => {
    expect(urls(`fetch("/api"); fetch(url); fetch(\`https://\${host}/x\`); fetch(\`https://a.com\${port}/x\`); other.fetch("https://z.com/"); fetch("chrome-extension://id/x");`)).toEqual([]);
  });
  test("records the line", () => {
    expect(analyzeApiUsage("a.ts", `\n\nfetch("https://a.com/");`).fetches[0]!.line).toBe(3);
  });
});

describe("the audit", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });
  async function audit(files: Record<string, string>, manifest: Record<string, unknown> = {}) {
    const dir = await mkdtemp(join(tmpdir(), "extkit-host-"));
    dirs.push(dir);
    await mkdir(join(dir, "entrypoints"), { recursive: true });
    await Bun.write(join(dir, "extkit.config.json"), JSON.stringify({ manifest: { name: "H", version: "1.0.0", description: "d", ...manifest } }));
    for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
    const report = await auditExtension(dir, { browser: "chrome" });
    return report.findings.filter((f) => f.code === "HOST_PERMISSION_SUGGESTED");
  }

  test("a fetch to a site no host permission covers is suggested, once per site, with file and line", async () => {
    const f = await audit({ "entrypoints/background.ts": `export default () => {};\nfetch("https://api.example.com/a");\nfetch("https://api.example.com/b");\nfetch("https://other.io/c");\n` });
    expect(f).toHaveLength(2);
    expect(f[0]).toMatchObject({ level: "info", file: "entrypoints/background.ts" });
    expect(f[0]!.message).toContain("entrypoints/background.ts:2");
    expect(f[0]!.fix).toContain(`"https://api.example.com/*"`);
  });

  test("covered by host_permissions, optional_host_permissions or <all_urls>: nothing", async () => {
    const code = { "entrypoints/background.ts": `fetch("https://api.example.com/a");\nexport default () => {};\n` };
    expect(await audit(code, { host_permissions: ["https://*.example.com/*"] })).toEqual([]);
    expect(await audit(code, { optional_host_permissions: ["https://api.example.com/*"] })).toEqual([]);
    expect(await audit(code, { host_permissions: ["<all_urls>"] })).toEqual([]);
  });

  test("content scripts and localhost are left alone", async () => {
    expect(await audit({ "entrypoints/page.content.ts": `fetch("https://api.example.com/a");\nexport default { matches: ["https://a.com/*"], main() {} };\n` })).toEqual([]);
    expect(await audit({ "entrypoints/background.ts": `fetch("http://localhost:3000/x");\nfetch("http://127.0.0.1:8080/");\nexport default () => {};\n` })).toEqual([]);
  });
});
