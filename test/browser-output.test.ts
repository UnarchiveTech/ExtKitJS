import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchExtensionBrowser } from "../src/browsers/browser";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test.skipIf(process.platform === "win32")("a browser that quits at once: what it wrote to its error output is kept, so the failure can say why", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-bout-"));
  dirs.push(dir);
  const fake = join(dir, "chrome");
  await Bun.write(fake, `#!/bin/sh\necho "Running as root without --no-sandbox is not supported" >&2\nexit 1\n`);
  await chmod(fake, 0o755);
  await Bun.write(join(dir, "manifest.json"), "{}");
  const launched = await launchExtensionBrowser(dir, dir, "chrome", undefined, { binary: fake, profileDir: join(dir, "profile"), captureOutput: true, headless: true });
  try {
    expect(launched?.output?.()).toContain("without --no-sandbox");
  } finally {
    launched?.kill();
  }
}, 60_000);
