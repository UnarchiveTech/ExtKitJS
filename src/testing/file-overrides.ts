// `ext.route` for the extension's own files in Firefox. Firefox does not tell a test about requests for `moz-extension://` files (WebDriver BiDi and the
// browser's own request hooks are HTTP only), so they cannot be watched or answered one by one. They are read from disk each time a page loads, though, so a route
// that names them replaces the file in the build folder for as long as the route lasts: a body or JSON answer writes that content, an abort (or a status of 400 and up)
// removes the file. The original is kept in memory and put back when the route is removed, when the test closes, and when the process exits.
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

/** What the file holds while a route is active: bytes, or `null` for a file that is gone. */
type Content = Uint8Array | null;

interface Layer {
  token: symbol;
  content: Content;
}

/** The files under a folder, as forward-slash paths relative to it. */
export function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(root, full).split("\\").join("/"));
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

const live = new Set<FileOverrides>();
let hooked = false;

export class FileOverrides {
  /** The content a file had before any route touched it (`null`: it did not exist). */
  private originals = new Map<string, Content>();
  private layers = new Map<string, Layer[]>();

  constructor(private readonly root: string) {
    live.add(this);
    if (!hooked) {
      hooked = true;
      // A run that is stopped must not leave a replaced file in the build folder.
      process.on("exit", () => {
        for (const o of live) o.restoreAllSync();
      });
    }
  }

  get active(): boolean {
    return this.layers.size > 0;
  }

  private path(rel: string): string {
    return join(this.root, ...rel.split("/"));
  }

  /** Puts `content` in the file until the returned function is called. Routes that overlap on a file stack: the newest wins and the one below is back when it goes. */
  async apply(rel: string, content: Content): Promise<() => Promise<void>> {
    const file = this.path(rel);
    if (!this.originals.has(rel)) this.originals.set(rel, existsSync(file) ? new Uint8Array(await readFile(file)) : null);
    const layer: Layer = { token: Symbol(rel), content };
    const stack = this.layers.get(rel) ?? [];
    stack.push(layer);
    this.layers.set(rel, stack);
    await this.write(rel, content);
    return async () => {
      const current = this.layers.get(rel);
      if (!current) return;
      const at = current.findIndex((l) => l.token === layer.token);
      if (at < 0) return;
      current.splice(at, 1);
      if (current.length === 0) {
        this.layers.delete(rel);
        await this.write(rel, this.originals.get(rel) ?? null);
        this.originals.delete(rel);
      } else {
        await this.write(rel, current[current.length - 1]!.content);
      }
    };
  }

  private async write(rel: string, content: Content): Promise<void> {
    const file = this.path(rel);
    if (content === null) await rm(file, { force: true });
    else {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
  }

  /** Puts every file back as it was. */
  async restoreAll(): Promise<void> {
    for (const rel of [...this.layers.keys()]) await this.write(rel, this.originals.get(rel) ?? null);
    this.layers.clear();
    this.originals.clear();
    live.delete(this);
  }

  restoreAllSync(): void {
    for (const rel of this.layers.keys()) {
      const original = this.originals.get(rel) ?? null;
      const file = this.path(rel);
      try {
        if (original === null) {
          if (existsSync(file)) unlinkSync(file);
        } else writeFileSync(file, original);
      } catch {
        /* the folder is gone */
      }
    }
    this.layers.clear();
    this.originals.clear();
  }
}

/** Reads a file for a test (used where a route's answer is a function of the file). */
export function readOriginal(root: string, rel: string): Uint8Array | null {
  const file = join(root, ...rel.split("/"));
  return existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
}
