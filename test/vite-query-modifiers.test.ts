import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";

test("build supports ?no-inline asset imports and ?worker&url imports", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-query-mods-"));
  try {
    mkdirSync(join(dir, "entrypoints", "popup"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(join(dir, "src", "my-worker.mjs"), "self.onmessage = (e) => self.postMessage(e.data);\n");
    writeFileSync(
      join(dir, "entrypoints", "popup", "main.ts"),
      [
        'import iconUrl from "@/src/icon.png?no-inline";',
        'import workerUrl from "@/src/my-worker.mjs?worker&url";',
        "console.log(iconUrl, workerUrl);",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "entrypoints", "popup", "index.html"),
      '<!doctype html><html><head><title>q</title></head><body><script type="module" src="./main.ts"></script></body></html>\n',
    );
    writeFileSync(
      join(dir, "extkit.config.ts"),
      'export default { alias: { "@/": "./" }, manifest: { name: "query-mods", version: "1.0.0", description: "test" } };\n',
    );

    const res = await buildExtension(dir);
    const outputs = res.outputs.map((o) => o.replaceAll("\\", "/"));
    expect(outputs.some((o) => o.includes("workers/") && o.endsWith(".js"))).toBe(true);
    const popupJs = res.outputs.find((o) => o.endsWith(".js") && !o.replaceAll("\\", "/").includes("workers/"));
    expect(popupJs).toBeDefined();
    expect(existsSync(popupJs!)).toBe(true);
    const code = readFileSync(popupJs!, "utf8");
    expect(code).toContain("workers/");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
