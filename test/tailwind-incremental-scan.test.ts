// A dev save used to scan the whole project for Tailwind classes again. The scan is now kept for the session and a save
// reads only the files that changed.
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tailwindCandidates, type TailwindScan, type TailwindScanning } from "../src/util/tailwind-scan";

/** A scanner that reads class names out of the files it is given, and counts what it was asked to do. */
function fakeOxide(files: Record<string, string>) {
  const calls = { scan: 0, scanFiles: [] as string[][] };
  class Scanner {
    constructor(readonly opts: unknown) {}
    scan() {
      calls.scan++;
      return Object.values(files).flatMap((t) => t.split(/\s+/).filter(Boolean));
    }
    scanFiles(input: Array<{ file: string; extension: string }>) {
      calls.scanFiles.push(input.map((i) => i.file));
      return input.flatMap((i) => (files[i.file] ?? "").split(/\s+/).filter(Boolean));
    }
  }
  return { oxide: { Scanner } as never, calls, files };
}

async function withFiles<T>(names: string[], run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-tw-scan-"));
  try {
    for (const n of names) await writeFile(join(dir, n), "x");
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const session = (changed: string[] | undefined, scans: Map<string, TailwindScan>): TailwindScanning => ({ scans, changed });

test("the first scan reads everything, a save reads only the changed file and adds its classes", async () => {
  await withFiles(["a.tsx", "b.tsx"], async (dir) => {
    const a = join(dir, "a.tsx");
    const b = join(dir, "b.tsx");
    const f = fakeOxide({ [a]: "p-1 m-2", [b]: "flex" });
    const scans = new Map<string, TailwindScan>();
    expect(tailwindCandidates(f.oxide, dir, session(undefined, scans)).sort()).toEqual(["flex", "m-2", "p-1"]);
    expect(f.calls.scan).toBe(1);

    f.files[a] = "p-1 m-2 text-red-500";
    const after = tailwindCandidates(f.oxide, dir, session([a], scans));
    expect(after.sort()).toEqual(["flex", "m-2", "p-1", "text-red-500"]);
    expect(f.calls.scan).toBe(1); // no second full scan
    expect(f.calls.scanFiles).toEqual([[a]]);
  });
});

test("a changed stylesheet or config starts the scan over", async () => {
  await withFiles(["a.tsx", "app.css", "tailwind.config.js", "package.json"], async (dir) => {
    const f = fakeOxide({ [join(dir, "a.tsx")]: "p-1" });
    const scans = new Map<string, TailwindScan>();
    tailwindCandidates(f.oxide, dir, session(undefined, scans));
    for (const name of ["app.css", "tailwind.config.js", "package.json"]) {
      const before = f.calls.scan;
      tailwindCandidates(f.oxide, dir, session([join(dir, name)], scans));
      expect(f.calls.scan).toBe(before + 1);
    }
  });
});

test("files outside the scanned folder, in build output or deleted are not read", async () => {
  await withFiles(["a.tsx"], async (dir) => {
    const f = fakeOxide({ [join(dir, "a.tsx")]: "p-1" });
    const scans = new Map<string, TailwindScan>();
    tailwindCandidates(f.oxide, dir, session(undefined, scans));
    const out = tailwindCandidates(f.oxide, dir, session([join(dir, "gone.tsx"), join(dir, "dist", "x.js"), join(dir, "node_modules", "p", "i.js"), join(dir, "..", "other.tsx")], scans));
    expect(out).toEqual(["p-1"]);
    expect(f.calls.scanFiles).toEqual([]);
  });
});

test("without a session every call scans the whole folder", async () => {
  await withFiles(["a.tsx"], async (dir) => {
    const f = fakeOxide({ [join(dir, "a.tsx")]: "p-1" });
    tailwindCandidates(f.oxide, dir, undefined);
    tailwindCandidates(f.oxide, dir, undefined);
    expect(f.calls.scan).toBe(2);
  });
});

test("the real scanner finds a new class from one changed file, when Tailwind is installed", async () => {
  let oxide: { Scanner: new (o: unknown) => TailwindScan["scanner"] } | undefined;
  try {
    // Not a dependency of this repo, so the name is built at run time and the type checker does not look for it.
    const name = "@tailwindcss/oxide";
    oxide = (await import(name)) as never;
  } catch {
    return; // Tailwind is not a dependency of this repo
  }
  await withFiles(["a.html"], async (dir) => {
    const file = join(dir, "a.html");
    await writeFile(file, `<div class="p-1 flex">`);
    const scans = new Map<string, TailwindScan>();
    expect(tailwindCandidates(oxide!, dir, session(undefined, scans))).toContain("flex");
    await writeFile(file, `<div class="p-1 flex text-red-500">`);
    const next = tailwindCandidates(oxide!, dir, session([file], scans));
    expect(next).toContain("text-red-500");
    expect(next).toContain("flex");
  });
});
