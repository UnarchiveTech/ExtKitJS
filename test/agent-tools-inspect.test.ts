import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectAgentTools } from "../src/runtime/webmcp";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function scan(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "extkit-agent-tools-"));
  dirs.push(dir);
  await Bun.write(join(dir, "lib", "tools.ts"), source);
  return (await inspectAgentTools(dir)).map((t) => `${t.name}|${t.description ?? ""}`);
}

test("a tool is found with or without type arguments", async () => {
  const found = await scan(`
defineAgentTool({ name: "plain", description: "Plain tool", execute() {} });
defineAgentTool<{ enabled?: boolean }>({ name: "generic", description: "Generic tool", execute() {} });
defineAgentTool<{ items: Record<string, string[]> }, { ok: boolean }>({ name: "nested_generic", description: "Nested generics", execute() {} });
void defineAgentTool <Args> ( { name: 'spaced', description: 'Spaced out' } );
`);
  expect(found).toEqual(["plain|Plain tool", "generic|Generic tool", "nested_generic|Nested generics", "spaced|Spaced out"]);
});

test("a tool with no description does not take the next tool's, or hide it", async () => {
  const found = await scan(`
defineAgentTool({ name: "first", execute() {} });
defineAgentTool({ name: "second", description: "Has one", execute() {} });
`);
  expect(found).toEqual(["first|", "second|Has one"]);
});

test("only the tool's own name and description are read, not fields inside its schema or its strings", async () => {
  const found = await scan(`
defineAgentTool({
  // name: "commented-out"
  inputSchema: { type: "object", properties: { name: { type: "string", description: "A person's name" } } },
  description: "Real description",
  name: "real_name",
  execute() { return "name: 'not-a-tool'"; },
});
`);
  expect(found).toEqual(["real_name|Real description"]);
});

test("a call that never closes is skipped without hanging", async () => {
  expect(await scan(`defineAgentTool<{ a: 1 }>({ name: "broken", description: "x"`)).toEqual([]);
});
