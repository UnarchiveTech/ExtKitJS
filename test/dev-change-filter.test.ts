import { expect, test } from "bun:test";
import { mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChangeFilter } from "../src/dev/change-filter";
import { shouldIgnoreDevFile } from "../src/dev/index";

test("a build's own reads are not edits, but a save, a new file and a delete are", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-filter-"));
  try {
    const started = Date.now();
    const filter = createChangeFilter(started);
    const old = join(dir, "icon.png");
    await writeFile(old, "png");
    await utimes(old, new Date(started - 60_000), new Date(started - 60_000));
    expect(filter(old, "change")).toBe(false); // an old file reported only because it was read
    expect(filter(old, "change")).toBe(false);

    await writeFile(old, "png edited"); // a save: new size and a new time
    expect(filter(old, "change")).toBe(true);
    expect(filter(old, "change")).toBe(false); // the same state again

    const moved = join(dir, "moved.ts");
    await writeFile(moved, "x");
    await utimes(moved, new Date(started - 60_000), new Date(started - 60_000));
    expect(filter(moved, "rename")).toBe(true); // a file moved in keeps its old time but is new

    const fresh = join(dir, "fresh.ts");
    await writeFile(fresh, "x");
    expect(filter(fresh, "change")).toBe(true); // saved after the session began

    await rename(fresh, join(dir, "gone.ts"));
    expect(filter(fresh, "rename")).toBe(true); // no longer there
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the config's temporary evaluation file is not watched", () => {
  expect(shouldIgnoreDevFile(".extkit-eval-123-abc-def.cjs")).toBe(true);
  expect(shouldIgnoreDevFile("src/.extkit-eval-1-a-b.cjs")).toBe(true);
  expect(shouldIgnoreDevFile("src/entrypoints/content.ts")).toBe(false);
});

test("the save line says which file was saved and which passes were rebuilt", async () => {
  const { formatDevSaveSummary } = await import("../src/dev/index");
  const result = {
    durationMs: 21,
    outDir: "/o",
    stageTimings: { passes: { background: 0, "content:a": 3.2, html: 0 }, skippedPasses: ["background", "html"] },
  };
  const change = { kind: "content-script-reload", target: "content" };
  const line = formatDevSaveSummary("src/a.content.ts", result as never, change as never, "only content scripts rebuilt");
  expect(line).toContain("content updated · 21ms · saved src/a.content.ts · rebuilt content:a (reused 2)");
  expect(line).toContain("content-script reload: only content scripts rebuilt");
  const none = formatDevSaveSummary("x.ts", { ...result, stageTimings: { passes: { html: 0 }, skippedPasses: ["html"] } } as never, { kind: "full-reload" } as never);
  expect(none).toContain("nothing rebuilt (reused 1)");
  expect(formatDevSaveSummary(undefined, result as never, change as never)).toContain("built in 21ms");
});

test("the watcher waits long enough to join one save's files, and no longer", async () => {
  const { DEV_DEBOUNCE_MS } = await import("../src/dev");
  // Shorter than ~10 ms splits a formatter's writes into two builds; every millisecond beyond ~30 is added to each save.
  expect(DEV_DEBOUNCE_MS).toBeGreaterThanOrEqual(10);
  expect(DEV_DEBOUNCE_MS).toBeLessThanOrEqual(30);
});
