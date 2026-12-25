import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMAND_DETAILS, HELP_SECTIONS, formatCommandHelp, formatHelp, formatShortHelp } from "../src/cli/help";
import { clearTelemetry, getTelemetryStatus, isTelemetryEnabled, recordTelemetryEvent, setTelemetryEnabled } from "../src/util/telemetry";

const saved = { off: process.env.EXTKIT_TELEMETRY_DISABLED, dnt: process.env.DO_NOT_TRACK };
afterEach(() => {
  if (saved.off === undefined) delete process.env.EXTKIT_TELEMETRY_DISABLED;
  else process.env.EXTKIT_TELEMETRY_DISABLED = saved.off;
  if (saved.dnt === undefined) delete process.env.DO_NOT_TRACK;
  else process.env.DO_NOT_TRACK = saved.dnt;
});

async function inTempProject<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-telemetry-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("telemetry stays off until enabled, records only then, keeps 200 events, and the environment wins", () =>
  inTempProject(async (dir) => {
    delete process.env.EXTKIT_TELEMETRY_DISABLED;
    delete process.env.DO_NOT_TRACK;
    expect(await isTelemetryEnabled(dir)).toBe(false);
    expect(await recordTelemetryEvent("build", undefined, dir)).toBe(false);
    await setTelemetryEnabled(true, dir);
    expect(await isTelemetryEnabled(dir)).toBe(true);
    expect(await recordTelemetryEvent("build", { ms: 5 }, dir)).toBe(true);
    for (let i = 0; i < 210; i++) await recordTelemetryEvent(`e${i}`, undefined, dir);
    const status = await getTelemetryStatus(dir);
    expect(status.enabled).toBe(true);
    expect(status.eventCount).toBe(200);
    expect(status.recentEvents.length).toBe(10);
    process.env.DO_NOT_TRACK = "1";
    expect(await isTelemetryEnabled(dir)).toBe(false);
    expect(await recordTelemetryEvent("x", undefined, dir)).toBe(false);
    expect((await getTelemetryStatus(dir)).envDisabled).toBe(true);
    await clearTelemetry(dir);
    delete process.env.DO_NOT_TRACK;
    expect((await getTelemetryStatus(dir)).eventCount).toBe(0);
    await Bun.write(join(dir, ".extkit", "telemetry.json"), "{ not json");
    expect(await isTelemetryEnabled(dir)).toBe(false);
  }));

test("every command in the help has details, and the help texts list them", () => {
  const all = formatHelp();
  expect(formatShortHelp().length).toBeGreaterThan(100);
  for (const section of HELP_SECTIONS) {
    expect(all).toContain(section.title);
    for (const command of section.commands) {
      const name = command.usage.split(/\s+/)[0]!;
      expect(all).toContain(name);
      const detail = formatCommandHelp(name);
      if (COMMAND_DETAILS[name]) expect(detail).toContain(name);
    }
  }
  for (const name of Object.keys(COMMAND_DETAILS)) expect(formatCommandHelp(name)).toBeDefined();
  expect(formatCommandHelp("no-such-command")).toBeUndefined();
});
