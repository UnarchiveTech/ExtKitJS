import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../src/build";

test("CSS root-relative /... URLs that exist in public/ resolve as external instead of failing the build", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-public-css-"));
  try {
    mkdirSync(join(dir, "entrypoints", "popup"), { recursive: true });
    mkdirSync(join(dir, "public", "fonts"), { recursive: true });
    writeFileSync(join(dir, "public", "fonts", "brand.css"), "body { font-family: Brand; }\n");
    writeFileSync(join(dir, "public", "fonts", "brand.woff2"), "fontdata");
    writeFileSync(
      join(dir, "entrypoints", "popup", "style.css"),
      '@import url("/fonts/brand.css");\n@font-face { font-family: "Brand"; src: url("/fonts/brand.woff2?v=1") format("woff2"); }\n',
    );
    writeFileSync(
      join(dir, "entrypoints", "popup", "main.ts"),
      'import "./style.css";\nconsole.log("ok");\n',
    );
    writeFileSync(
      join(dir, "entrypoints", "popup", "index.html"),
      '<!doctype html><html><head><title>t</title></head><body><script type="module" src="./main.ts"></script></body></html>\n',
    );
    writeFileSync(
      join(dir, "extkit.config.ts"),
      'export default { manifest: { name: "pub-css", version: "1.0.0", description: "test" } };\n',
    );

    const res = await buildExtension(dir);
    expect(res.outputs.length).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CSS root-relative /... URLs respect a custom publicDir in extkit.config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-public-custom-"));
  try {
    mkdirSync(join(dir, "entrypoints", "options"), { recursive: true });
    mkdirSync(join(dir, "static", "fonts"), { recursive: true });
    writeFileSync(join(dir, "static", "fonts", "open-sans.woff2"), "fontdata");
    writeFileSync(
      join(dir, "entrypoints", "options", "options.css"),
      '@font-face { font-family: "Open Sans"; src: url("/fonts/open-sans.woff2") format("woff2"); }\n',
    );
    writeFileSync(
      join(dir, "entrypoints", "options", "main.ts"),
      'import "./options.css";\nconsole.log("ok");\n',
    );
    writeFileSync(
      join(dir, "entrypoints", "options", "index.html"),
      '<!doctype html><html><head><title>t</title></head><body><script type="module" src="./main.ts"></script></body></html>\n',
    );
    writeFileSync(
      join(dir, "extkit.config.ts"),
      'export default { publicDir: "static", manifest: { name: "pub-custom", version: "1.0.0", description: "test" } };\n',
    );

    const res = await buildExtension(dir);
    expect(res.outputs.length).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
