import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareBuildOutputs } from "../src/quality/parity";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function build(contentScripts: unknown[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-parity-"));
  dirs.push(dir);
  await Bun.write(
    join(dir, "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "P", version: "1.0.0", content_scripts: contentScripts }),
  );
  return dir;
}

const one = { matches: ["https://a.com/*", "https://b.com/*"], js: ["one.js"] };
const two = { matches: ["https://c.com/*"], js: ["two.js"], world: "MAIN" };

test("parity ignores the order of content scripts and of their matches", async () => {
  const a = await build([one, two]);
  const b = await build([two, { ...one, matches: ["https://b.com/*", "https://a.com/*"] }]);
  const report = await compareBuildOutputs(a, b);
  expect(report.contentScripts.scopeDiffs).toEqual([]);
});

test("parity still reports a real difference in a content script", async () => {
  const a = await build([one, two]);
  const b = await build([two, { ...one, run_at: "document_start" }]);
  const report = await compareBuildOutputs(a, b);
  expect(report.contentScripts.scopeDiffs.map((d) => d.field)).toContain("run_at");
});
