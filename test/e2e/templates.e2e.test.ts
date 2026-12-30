/**
 * Scaffolds every `extkit init` template, installs its dependencies and builds it.
 * Opt-in (needs network and a built `dist/`): `bun run build:cli && bun run test:e2e:templates`.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension, initProject } from "../../src";
import type { InitTemplate } from "../../src/project/init";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const TEMPLATES: InitTemplate[] = ["vanilla-ts", "react-ts", "vue-ts", "svelte-ts", "solid-ts", "webmcp", "workflow"];
const enabled = process.env.EXTKIT_E2E === "1";
const run = enabled ? test : test.skip;
const created: string[] = [];
let tarball = "";

// Install the packed tarball (what users get from npm), so `files`, `bin` and `exports` are tested too.
beforeAll(async () => {
  if (!enabled) return;
  const out = await mkdtemp(join(tmpdir(), "extkit-pack-"));
  created.push(out);
  const pack = Bun.spawn(["bun", "pm", "pack", "--destination", out, "--quiet"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const err = await new Response(pack.stderr).text();
  expect(await pack.exited, err).toBe(0);
  tarball = join(out, [...new Bun.Glob("*.tgz").scanSync(out)][0]!);
}, 120_000);

afterAll(async () => {
  await Promise.all(created.map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
});

for (const template of TEMPLATES) {
  run(
    `init --template ${template} installs and builds`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), `extkit-tpl-${template}-`));
      created.push(root);
      const dir = join(root, "app");
      await initProject(dir, template);

      // Test the code in this checkout (as a packed tarball), not whatever is published to npm.
      const pkgPath = join(dir, "package.json");
      const pkgJson = await Bun.file(pkgPath).json();
      pkgJson.devDependencies.extkitjs = `file:${tarball}`;
      await Bun.write(pkgPath, JSON.stringify(pkgJson, null, 2));

      const install = Bun.spawn(["bun", "install"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      const installErr = await new Response(install.stderr).text();
      expect(await install.exited, installErr).toBe(0);

      const result = await buildExtension(dir, { browser: "chrome" });
      expect(existsSync(result.manifestPath)).toBe(true);
      const manifest = await Bun.file(result.manifestPath).json();
      expect(manifest.manifest_version).toBe(3);
      expect(typeof manifest.name).toBe("string");
    },
    180_000,
  );
}
