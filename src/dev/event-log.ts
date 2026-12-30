// `.extkit/events.ndjson`: what `extkit dev` saw, one JSON object per line, newest last. An agent or a script that started `extkit dev` in the
// background reads (or tails) this file to learn that a build finished, failed, or that the extension reloaded, without parsing the terminal.
// It starts empty with each session and is cut to its newest half when it passes a size limit, so a long session does not grow it without end.
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_BYTES = 512 * 1024;

export function getEventLogPath(rootDir: string, browser?: string): string {
  if (browser !== undefined && !NAME.test(browser)) throw new Error(`Invalid browser name "${browser}".`);
  return join(resolve(rootDir), ".extkit", browser ? `events-${browser}.ndjson` : "events.ndjson");
}

/** Empties the log for a new session (and creates its folder). */
export async function resetEventLog(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "");
}

/** Adds one event. A failure to write is never a failure of the dev session, so it is not thrown. */
export async function appendEvent(path: string, event: Record<string, unknown>): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify(event)}\n`);
    const size = (await stat(path)).size;
    if (size > MAX_BYTES) {
      const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);
      await writeFile(path, `${lines.slice(Math.floor(lines.length / 2)).join("\n")}\n`);
    }
  } catch {
    /* the log is a convenience */
  }
}

export async function removeEventLog(path: string): Promise<void> {
  if (existsSync(path)) await rm(path, { force: true });
}
