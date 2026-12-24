/**
 * Builds an extension for Safari, wraps it in an Xcode project with Apple's converter, and compiles the macOS app
 * with `xcodebuild` (ad-hoc signed, nothing is opened). Needs macOS with Xcode, so it is skipped everywhere else.
 * Opt-in: `EXTKIT_E2E=1 bun test test/e2e/safari.e2e.test.ts`. CI runs it on a macOS runner.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../../src";
import { convertSafariExtension } from "../../src/publish/safari";

const enabled = process.env.EXTKIT_E2E === "1" && process.platform === "darwin";
const run = enabled ? test : test.skip;
const created: string[] = [];

afterAll(async () => {
  await Promise.all(created.map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
});

async function find(dir: string, suffix: string): Promise<string | undefined> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, e.name);
    if (e.name.endsWith(suffix)) return path;
    if (e.isDirectory()) {
      const hit = await find(path, suffix);
      if (hit) return hit;
    }
  }
  return undefined;
}

run(
  "a Safari build converts to an Xcode project that compiles, with the extension inside the app",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-safari-"));
    created.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "safari-e2e", version: "1.0.0" }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifest: { name: "Safari E2E", version: "1.0.0", description: "Wrapped by the Safari end-to-end test.", permissions: ["storage"] } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), "console.log(\"background\");\n");
    await Bun.write(join(root, "entrypoints", "popup", "index.html"), '<!doctype html><script type="module" src="./main.ts"></script>');
    await Bun.write(join(root, "entrypoints", "popup", "main.ts"), "document.title = \"popup\";\n");
    const built = await buildExtension(root, { browser: "safari" });
    const manifest = await Bun.file(built.manifestPath).json();
    expect(manifest.manifest_version).toBe(3);

    const projectLocation = join(root, ".extkit", "safari");
    const converted = await convertSafariExtension({
      outDir: built.outDir,
      appName: "ExtkitE2E",
      bundleIdentifier: "dev.extkit.e2e",
      projectLocation,
    });
    expect(converted.message).not.toContain("error");
    expect(converted.ok).toBe(true);
    const project = await find(projectLocation, ".xcodeproj");
    expect(project).toBeDefined();

    const derived = join(projectLocation, "build");
    const xcode = Bun.spawn(
      [
        "xcodebuild", "-project", project!, "-scheme", "ExtkitE2E (macOS)", "-configuration", "Debug",
        "-derivedDataPath", derived, "CODE_SIGN_IDENTITY=-", "CODE_SIGNING_REQUIRED=YES", "CODE_SIGNING_ALLOWED=YES", "DEVELOPMENT_TEAM=", "build",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [out, err, code] = await Promise.all([new Response(xcode.stdout).text(), new Response(xcode.stderr).text(), xcode.exited]);
    expect(code, `${out.split("\n").filter((l) => /error:/.test(l)).join("\n")}\n${err}`).toBe(0);

    const app = await find(join(derived, "Build", "Products", "Debug"), ".app");
    expect(app).toBeDefined();
    const appex = await find(app!, ".appex");
    expect(appex, "the app has no Safari extension inside").toBeDefined();
    const bundled = await Bun.file(join(appex!, "Contents", "Resources", "manifest.json")).json();
    expect(bundled.name).toBe(manifest.name);
    expect(existsSync(join(appex!, "Contents", "Resources", "background.js"))).toBe(true);
  },
  300_000,
);
