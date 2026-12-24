import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { commandHandlers } from "../src/cli/commands";
import { handleMcpRequest } from "../src/mcp/server";

const ROOT = join(import.meta.dir, "..");
const read = (rel: string) => Bun.file(join(ROOT, rel)).text();

describe("agent skill", () => {
  test("has the front matter agents need", async () => {
    const text = await read("skills/extkitjs/SKILL.md");
    const m = text.match(/^---\n([\s\S]*?)\n---\n/);
    expect(m).not.toBeNull();
    const meta = Bun.YAML.parse(m![1]!) as { name: string; description: string };
    expect(meta.name).toBe("extkitjs");
    expect(meta.description.length).toBeGreaterThan(40);
    expect(meta.description.length).toBeLessThan(1024);
  });

  test("every `extkit <command>` it shows is a real command", async () => {
    const text = await read("skills/extkitjs/SKILL.md");
    const used = new Set([...text.matchAll(/`extkit ([a-z][a-z-]*)/g)].map((x) => x[1]!));
    expect(used.size).toBeGreaterThan(8);
    // `help` and `version` are answered before the command table.
    const known = [...Object.keys(commandHandlers), "help", "version"];
    for (const cmd of used) expect(known, `extkit ${cmd}`).toContain(cmd);
  });

  test("every template it lists exists, and every import path it shows is a package export", async () => {
    const text = await read("skills/extkitjs/SKILL.md");
    const initSrc = await read("src/project/init.ts");
    const union = initSrc.match(/export type InitTemplate =([\s\S]*?);/)![1]!;
    const real = new Set([...union.matchAll(/"([a-z-]+)"/g)].map((x) => x[1]!));
    const listed = text.match(/--template <([^>]+)>/)![1]!.split("\\|");
    for (const t of listed) expect(real.has(t), t).toBe(true);

    const pkg = JSON.parse(await read("package.json")) as { exports: Record<string, unknown>; files: string[] };
    for (const [, spec] of text.matchAll(/from "(extkitjs[^"]*)"/g)) {
      const sub = spec === "extkitjs" ? "." : "./" + spec!.slice("extkitjs/".length);
      expect(Object.keys(pkg.exports), spec).toContain(sub);
    }
    expect(pkg.files).toContain("skills");
  });
});

describe("Context7 config", () => {
  test("is valid and points at folders that exist", async () => {
    const cfg = JSON.parse(await read("context7.json")) as {
      projectTitle: string;
      description: string;
      folders: string[];
      rules: string[];
    };
    expect(cfg.projectTitle).toBe("ExtKitJS");
    expect(cfg.description.length).toBeGreaterThan(20);
    expect(cfg.folders.length).toBeGreaterThan(0);
    for (const f of cfg.folders) expect(existsSync(join(ROOT, f)), f).toBe(true);
    expect(cfg.rules.length).toBeGreaterThan(0);
  });
});

describe("MCP guide", () => {
  test("lists exactly the tools the server offers, and the roots variable it reads", async () => {
    const doc = await read("docs/docs/guide/essentials/mcp-server.md");
    process.env.EXTKIT_MCP_ALLOW_CONTROL = "1"; // the opt-in tools are documented too
    const res = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    delete process.env.EXTKIT_MCP_ALLOW_CONTROL;
    const tools = (res!.result as { tools: Array<{ name: string; inputSchema: { properties: object } }> }).tools;
    const documented = [...doc.matchAll(/^\| `(extkit_[a-z_]+)` \|/gm)].map((x) => x[1]!);
    expect(documented.sort()).toEqual(tools.map((t) => t.name).sort());
    for (const t of tools) {
      const row = doc.split("\n").find((l) => l.startsWith(`| \`${t.name}\``))!;
      for (const arg of Object.keys(t.inputSchema.properties)) expect(row, `${t.name} ${arg}`).toContain(`\`${arg}\``);
    }
    expect(doc).toContain("EXTKIT_MCP_ROOTS");
    expect(doc).toContain("EXTKIT_MCP_ROOTS=\"");
    expect(await read("src/mcp/server.ts")).toContain("EXTKIT_MCP_ROOTS");
  });
});

describe("docs wiring", () => {
  test("the new pages exist, are in the sidebar and in llms.txt, and their links resolve", async () => {
    const nav = await read("docs/bunpress.config.ts");
    const llms = await read("docs/docs/public/llms.txt");
    for (const page of ["ai-access", "mcp-server", "browser-mcp-servers", "modules", "content-script-esm"]) {
      const file = join(ROOT, "docs/docs/guide/essentials", `${page}.md`);
      expect(existsSync(file), page).toBe(true);
      expect(nav).toContain(`/guide/essentials/${page}"`);
      expect(llms).toContain(`/guide/essentials/${page}`);
      const text = await Bun.file(file).text();
      for (const [, rel] of text.matchAll(/\]\((\.{1,2}\/[^)#]+\.md)/g)) {
        expect(existsSync(join(file, "..", rel!)), `${page} -> ${rel}`).toBe(true);
      }
    }
  });
});
