import { statSync } from "node:fs";

/**
 * Decides whether a file-watcher event is a real edit. Building reads the project's own files (`public/` is copied into
 * the output, the config is evaluated through a temporary file) and macOS reports that as changes, so a build used to
 * cause the next build, round and round, and each round reloaded the extension. An event counts only when the file's
 * modified time or size differs from what was last seen, or when the file is gone. A file not seen before counts when
 * it was modified after the session started (or when it is new: a "rename" event), so the first edit is never lost.
 */
export function createChangeFilter(startedAtMs = Date.now()): (absPath: string, event?: string) => boolean {
  const seen = new Map<string, string>();
  return (absPath, event = "change") => {
    let key: string;
    let mtimeMs: number;
    try {
      const s = statSync(absPath);
      key = `${s.mtimeMs}:${s.size}`;
      mtimeMs = s.mtimeMs;
    } catch {
      seen.delete(absPath);
      return true; // deleted or renamed away
    }
    const before = seen.get(absPath);
    seen.set(absPath, key);
    if (before === key) return false;
    // First sight of an old file that only reports a change: reading it caused the event, nobody saved it.
    if (before === undefined && event === "change" && mtimeMs < startedAtMs) return false;
    return true;
  };
}
