import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBrowserFixture } from "../src/quality/rehearsal";
import { formatSmokeReport } from "../src/cli/ui";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test("a failed smoke check says why in the text report, once for both runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-smoke-err-"));
  dirs.push(dir);
  await Bun.write(join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "S", version: "1.0.0" }));
  const reason = "Could not launch chrome with remote debugging for /x (binary: /y).";
  const fixture = await runBrowserFixture(
    { expectedDir: dir, actualDir: dir, allowedUrl: "http://127.0.0.1:1/allowed", excludedUrl: "http://127.0.0.1:1/excluded", expectedBgReply: { ok: true } },
    { simulate: async () => ({ allowedInjected: false, excludedInjected: false, bgReply: undefined, errors: [reason] }) },
  );
  expect(fixture.passed).toBe(false);
  expect(fixture.summary.filter((l) => l === `Error: ${reason}`)).toHaveLength(1);
  const text = formatSmokeReport({ passed: false, popupJsBytes: 0, popupCssBytes: 0, fixture });
  expect(text).toContain(`Error: ${reason}`);
});
