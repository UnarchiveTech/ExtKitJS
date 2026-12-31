// Browsers that extkit starts must not outlive the run. A test that times out, a run that is stopped with Ctrl-C or a launch that fails half way used to leave the
// browser (and the helper processes it starts) running: hundreds of them after a day of runs, and a load average that made every later run time out. Every browser
// is written down here when it starts; one that is still running when this process exits or is signalled is stopped, with the processes that use its profile folder.
import { spawnSync } from "node:child_process";

interface Live {
  pid: number;
  /** The profile folder of the browser: every process of it has this on its command line. */
  profileDir: string;
}

const live = new Set<Live>();
let hooked = false;

/** `pkill`'s pattern is a regular expression: a folder name must match as written. */
export function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Stops the processes that still have this profile folder on their command line (the helpers of a browser that has quit). Never touches a process by number. */
export function sweepProfile(profileDir: string, run: typeof spawnSync = spawnSync): void {
  if (process.platform === "win32" || !profileDir) return;
  try {
    // Found by `pgrep` and stopped one by one, so this process (whose own command line may name the folder) is never one of them.
    const found = run("pgrep", ["-f", escapeForPattern(profileDir)], { encoding: "utf8" });
    for (const word of String(found.stdout ?? "").split(/\s+/)) {
      const pid = Number(word);
      if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone already */
      }
    }
  } catch {
    /* no pgrep, or nothing to stop */
  }
}

/** Stops a browser and the processes of its profile folder at once (no waiting): for the moment this process is going away. */
export function killBrowserNow(entry: Live, run: typeof spawnSync = spawnSync): void {
  try {
    if (process.platform === "win32") {
      run("taskkill", ["/F", "/T", "/PID", String(entry.pid)], { stdio: "ignore" });
      return;
    }
    // Helpers (renderers, GPU, the extension host) have the profile folder on their command line; they are the ones left behind when only the parent is stopped.
    sweepProfile(entry.profileDir, run);
    process.kill(entry.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

function killAll(): void {
  for (const entry of live) killBrowserNow(entry);
  live.clear();
}

function hook(): void {
  if (hooked) return;
  hooked = true;
  process.on("exit", killAll);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      killAll();
      // Whoever sent the signal wanted this process gone: 128 + the signal number, as a shell reports it.
      process.exit(128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[signal]));
    });
  }
}

/** Writes a browser down; the returned function takes it off the list (when it has quit by itself or was stopped). */
export function trackBrowser(pid: number, profileDir: string): () => void {
  hook();
  const entry: Live = { pid, profileDir };
  live.add(entry);
  return () => void live.delete(entry);
}

/** How many browsers are written down (for tests). */
export function trackedBrowserCount(): number {
  return live.size;
}

/** Stops everything that is written down now (for tests and for a clean shutdown). */
export function killTrackedBrowsers(): void {
  killAll();
}
