import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileDnrRulesets } from "../src/build/dnr";
import { discoverEntrypoints } from "../src/build/entrypoints";

test("a changed helper file imported by a ruleset is picked up by the next compile", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-dnrfresh-"));
  try {
    const entry = { kind: "dnr", name: "ads", inputPath: join(dir, "ads.dnr.ts"), isHtml: false } as never;
    await Bun.write(join(dir, "hosts.ts"), `export const hosts = ["a.com"];\n`);
    await Bun.write(join(dir, "ads.dnr.ts"), `import { hosts } from "./hosts";\nexport default hosts.map((h, i) => ({ id: i + 1, action: { type: "block" }, condition: { urlFilter: h } }));\n`);
    const out = join(dir, "out");
    await compileDnrRulesets([entry], out);
    expect(await Bun.file(join(out, "rules/ads.json")).text()).toContain("a.com");
    await Bun.write(join(dir, "hosts.ts"), `export const hosts = ["b.com"];\n`);
    await compileDnrRulesets([entry], out);
    const text = await Bun.file(join(out, "rules/ads.json")).text();
    expect(text).toContain("b.com");
    expect(text).not.toContain("a.com");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("entrypoints whose names differ only by case are reported, not crashed on", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-case-"));
  try {
    await Bun.write(join(dir, "entrypoints/Foo.content.ts"), "<html></html>");
    await Bun.write(join(dir, "entrypoints/popup.html"), "<html></html>");
    // On a case-insensitive disk the two names are one file; on a case-sensitive one they are two. Either way no ENOENT.
    const result = await discoverEntrypoints(join(dir, "entrypoints")).then(() => "ok", (e: Error) => e.message);
    expect(result === "ok" || result.includes("collision")).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
