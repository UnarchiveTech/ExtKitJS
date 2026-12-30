import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateWxtProject } from "../src/migrate/wxt-migrate";

test("every wxt/* import the build can serve is rewritten, and files named config.ts are not skipped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-wxtimports-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "w", version: "1.0.0", devDependencies: { wxt: "^0.20.0" } }));
    await Bun.write(join(dir, "wxt.config.ts"), `import { defineConfig } from "wxt";\nexport default defineConfig({});\n`);
    await Bun.write(
      join(dir, "entrypoints/content.ts"),
      [
        `import { createShadowRootUi } from "wxt/utils/content-script-ui/shadow-root";`,
        `import { MatchPattern } from "wxt/utils/match-patterns";`,
        `import { defineAppConfig } from "wxt/utils/define-app-config";`,
        `export default defineContentScript({ matches: ["https://a.com/*"], main() {} });`,
      ].join("\n"),
    );
    await Bun.write(join(dir, "utils/config.ts"), `import { storage } from "wxt/utils/storage";\nexport const s = storage;\n`);
    await Bun.write(join(dir, "utils/x.test.ts"), `import { fakeBrowser } from "wxt/testing";\nimport { f } from "wxt/testing/fake-browser";\n`);
    await migrateWxtProject(dir, { dryRun: false });
    const content = await Bun.file(join(dir, "entrypoints/content.ts")).text();
    expect(content).not.toContain('"wxt/');
    expect(await Bun.file(join(dir, "utils/config.ts")).text()).not.toContain('"wxt/');
    const test = await Bun.file(join(dir, "utils/x.test.ts")).text();
    expect(test).toContain('"extkitjs/testing"');
    expect(test).not.toContain('"wxt/');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
