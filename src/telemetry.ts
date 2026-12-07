import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface TelemetryEventRecord {
  ts: string;
  event: string;
  data?: Record<string, unknown>;
}

export interface TelemetryState {
  enabled: boolean;
  events: TelemetryEventRecord[];
}

function getTelemetryPath(rootDir?: string): string {
  if (rootDir) return join(resolve(rootDir), ".extkit", "telemetry.json");
  return join(homedir(), ".extkit", "telemetry.json");
}

function isEnvDisabled(): boolean {
  return process.env.EXTKIT_TELEMETRY_DISABLED === "1" || process.env.DO_NOT_TRACK === "1";
}

async function readTelemetryState(path: string): Promise<TelemetryState> {
  if (!existsSync(path)) return { enabled: false, events: [] };
  try {
    const parsed = JSON.parse(await Bun.file(path).text()) as Partial<TelemetryState>;
    return {
      enabled: Boolean(parsed.enabled),
      events: Array.isArray(parsed.events) ? parsed.events : [],
    };
  } catch {
    return { enabled: false, events: [] };
  }
}

export async function isTelemetryEnabled(rootDir?: string): Promise<boolean> {
  if (isEnvDisabled()) return false;
  const state = await readTelemetryState(getTelemetryPath(rootDir));
  return state.enabled;
}

export async function setTelemetryEnabled(enabled: boolean, rootDir?: string): Promise<TelemetryState> {
  const path = getTelemetryPath(rootDir);
  const state = await readTelemetryState(path);
  state.enabled = enabled;
  await mkdir(join(path, ".."), { recursive: true });
  await Bun.write(path, JSON.stringify(state, null, 2) + "\n");
  return state;
}

export async function recordTelemetryEvent(
  event: string,
  data?: Record<string, unknown>,
  rootDir?: string,
): Promise<boolean> {
  if (isEnvDisabled()) return false;
  const path = getTelemetryPath(rootDir);
  const state = await readTelemetryState(path);
  if (!state.enabled) return false;
  state.events.push({
    ts: new Date().toISOString(),
    event,
    ...(data ? { data } : {}),
  });
  if (state.events.length > 200) {
    state.events.splice(0, state.events.length - 200);
  }
  await mkdir(join(path, ".."), { recursive: true });
  await Bun.write(path, JSON.stringify(state, null, 2) + "\n");
  return true;
}

export async function getTelemetryStatus(rootDir?: string): Promise<{
  enabled: boolean;
  envDisabled: boolean;
  path: string;
  eventCount: number;
  recentEvents: TelemetryEventRecord[];
}> {
  const path = getTelemetryPath(rootDir);
  const envDisabled = isEnvDisabled();
  const state = await readTelemetryState(path);
  return {
    enabled: !envDisabled && state.enabled,
    envDisabled,
    path,
    eventCount: state.events.length,
    recentEvents: state.events.slice(-10),
  };
}

export async function clearTelemetry(rootDir?: string): Promise<void> {
  const path = getTelemetryPath(rootDir);
  await rm(path, { force: true }).catch(() => {});
}
