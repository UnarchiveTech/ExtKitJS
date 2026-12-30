// `.extkit/ready.json`: written by `extkit dev` once its first build is done and its browser (if any) is up, removed when it stops. A script or an
// agent that starts `extkit dev` in the background waits for it (`extkit wait`) instead of guessing with `sleep`. The process id and the time that
// process started are recorded, so a file left behind by a crashed session whose id another program has since taken is not taken for a live one.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

export interface ReadyInfo {
  ready: true;
  /** The `extkit dev` process. */
  pid: number;
  /** When that process started (milliseconds since 1970), to tell it from another program that was given the same pid later. */
  pidStartedAt?: number | undefined;
  readyAt: string;
  browser: string;
  /** The dev server's port and address. */
  port: number;
  origin: string;
  outDir: string;
  browserPid?: number | undefined;
  extensionId?: string | undefined;
  /** The browser's debugging port (Chrome's DevTools port, Firefox's BiDi port). */
  debugPort?: number | undefined;
  openedUrl?: string | undefined;
  /** The control session file of this session, relative to the project. */
  controlSession: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function getReadyFilePath(rootDir: string, browser?: string): string {
  if (browser !== undefined && !NAME.test(browser)) throw new Error(`Invalid browser name "${browser}".`);
  return join(resolve(rootDir), ".extkit", browser ? `ready-${browser}.json` : "ready.json");
}

/** `ps`' elapsed time, `[[dd-]hh:]mm:ss`, in milliseconds. Undefined for anything else. */
export function parseElapsed(text: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return undefined;
  const [, d, h, min, s] = m;
  return (((Number(d ?? 0) * 24 + Number(h ?? 0)) * 60 + Number(min)) * 60 + Number(s)) * 1000;
}

/**
 * When a process started (milliseconds since 1970), from how long `ps` says it has run (macOS, Linux). Undefined where that is not known
 * (Windows) or the process does not exist. The elapsed time is used, not the start date `ps` prints, because that date is in the local time zone
 * of whoever reads it and a test runner can have another one than the program it starts.
 */
export async function processStartTime(pid: number): Promise<number | undefined> {
  if (process.platform === "win32") return undefined;
  try {
    const proc = Bun.spawn(["ps", "-o", "etime=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    const elapsed = parseElapsed(text);
    return elapsed === undefined ? undefined : Date.now() - elapsed;
  } catch {
    return undefined;
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Writes `ready.json` (the latest session) and `ready-<browser>.json` (this browser's, for `dev -b chrome,firefox`). */
export async function writeReadyFile(rootDir: string, info: Omit<ReadyInfo, "ready" | "pid" | "pidStartedAt" | "readyAt" | "controlSession"> & { pid?: number }): Promise<void> {
  const pid = info.pid ?? process.pid;
  const body: ReadyInfo = {
    ...info,
    ready: true,
    pid,
    pidStartedAt: await processStartTime(pid),
    readyAt: new Date().toISOString(),
    controlSession: `.extkit/control-session-${info.browser}.json`,
  };
  await mkdir(join(resolve(rootDir), ".extkit"), { recursive: true });
  const text = JSON.stringify(body, null, 2) + "\n";
  await Bun.write(getReadyFilePath(rootDir), text);
  await Bun.write(getReadyFilePath(rootDir, info.browser), text);
}

/** Removes the files this session wrote; one that another session has since replaced stays. */
export async function removeReadyFile(rootDir: string, browser: string, pid = process.pid): Promise<void> {
  for (const path of [getReadyFilePath(rootDir), getReadyFilePath(rootDir, browser)]) {
    const info = await readReadyFile(path);
    if (!info || info.pid === pid) await rm(path, { force: true }).catch(() => {});
  }
}

async function readReadyFile(path: string): Promise<ReadyInfo | undefined> {
  if (!existsSync(path)) return undefined;
  try {
    const info = JSON.parse(await readFile(path, "utf8")) as Partial<ReadyInfo>;
    return info.ready === true && typeof info.pid === "number" ? (info as ReadyInfo) : undefined;
  } catch {
    return undefined;
  }
}

export interface WaitForReadyOptions {
  browser?: string | undefined;
  timeoutMs?: number;
  pollMs?: number;
  /** Test hooks. */
  isAlive?: (pid: number) => boolean;
  startTime?: (pid: number) => Promise<number | undefined>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** True when the file describes a running session: its process exists and, where both times are known, it is the one that started then. */
export async function describesLiveSession(info: ReadyInfo, options: Pick<WaitForReadyOptions, "isAlive" | "startTime"> = {}): Promise<boolean> {
  if (!(options.isAlive ?? isProcessAlive)(info.pid)) return false;
  if (info.pidStartedAt === undefined) return true;
  const actual = await (options.startTime ?? processStartTime)(info.pid);
  // `ps` counts whole seconds, and the two readings were taken at different moments.
  return actual === undefined || Math.abs(actual - info.pidStartedAt) <= 3000;
}

/** Waits until a dev session in `rootDir` says it is ready. Throws when the time is up. */
export async function waitForReady(rootDir: string, options: WaitForReadyOptions = {}): Promise<ReadyInfo> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = now() + (options.timeoutMs ?? 120_000);
  const path = getReadyFilePath(rootDir, options.browser);
  let sawStale = false;
  for (;;) {
    const info = await readReadyFile(path);
    if (info) {
      if (await describesLiveSession(info, options)) return info;
      sawStale = true;
    }
    if (now() >= deadline) {
      throw new Error(
        sawStale
          ? `The dev session that wrote ${path} is no longer running. Start \`extkit dev\` again.`
          : `No dev session became ready in ${resolve(rootDir)} (${path} was not written). Is \`extkit dev\` running there?`,
      );
    }
    await sleep(options.pollMs ?? 150);
  }
}
