import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "src", "cli.ts");

test("prepare and listing print one JSON document with --json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-json-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "j", version: "1.0.0", description: "A test extension" }));
    await Bun.write(join(dir, "entrypoints/background.ts"), "export default { main() {} };\n");
    for (const command of ["prepare", "listing"]) {
      const proc = Bun.spawn(["bun", cli, command, "--json", dir], { stdout: "pipe", stderr: "pipe" });
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      const parsed = JSON.parse(out) as Record<string, unknown>;
      if (command === "prepare") expect(typeof parsed.extkitDir).toBe("string");
      else expect(typeof parsed.markdown).toBe("string");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
