// How long `extkit dev` takes to rebuild after one file is saved, on the heavy fixture (~1 MB of output).
// Starts a dev session with no browser, saves a small component repeatedly and times each edit until the
// next rebuild line. Setup: `cd bench/fixture-heavy && bun install`. Run: `bun run bench:rebuild`.
// `EXTKIT_BENCH_FIXTURE=svelte` runs it on bench/fixture-svelte instead (a Svelte 5 popup of about 3 MB; setup: `cd bench/fixture-svelte && bun install`;
// `bun run bench:rebuild:svelte`). WXT is not compared: its dev mode did not rebuild on a saved file when started without a browser.
import { existsSync } from "node:fs";
import { appendFile, cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";

const KIND = process.env.EXTKIT_BENCH_FIXTURE === "svelte" ? "svelte" : "heavy";
const FIXTURE_NAME = KIND === "svelte" ? "fixture-svelte" : "fixture-heavy";
const FIXTURE = join(import.meta.dir, FIXTURE_NAME);
const DIST_CLI = join(import.meta.dir, "..", "dist", "cli.js");
const SRC_CLI = join(import.meta.dir, "..", "src", "cli.ts");
const EXTKIT_CLI = existsSync(DIST_CLI) ? DIST_CLI : SRC_CLI;
const EDITS = Number(process.env.EXTKIT_BENCH_ITERS ?? 10);

if (!existsSync(join(FIXTURE, "node_modules"))) {
  console.error(`Run \`cd bench/${FIXTURE_NAME} && bun install\` first.`);
  process.exit(1);
}
await Bun.spawn([process.execPath, join(FIXTURE, "generate.ts")], { cwd: FIXTURE }).exited;

// Work in a copy so the fixture is never touched.
const work = await mkdtemp(join(os.tmpdir(), "extkit-rebuild-bench-"));
const dir = join(work, "app");
await cp(FIXTURE, dir, { recursive: true, filter: (src) => !/[\\/](dist-wxt|dist-extkit|\.extkit|\dist|\.wxt)([\\/]|$)/.test(src) });

const proc = Bun.spawn([process.execPath, EXTKIT_CLI, "dev", dir], { cwd: dir, stdout: "pipe", stderr: "pipe", env: process.env });
const builds: Array<{ at: number; internalMs: number }> = [];
let log = "";
const reader = (async () => {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      log += line + "\n";
      // The first build prints "built in 466ms"; later ones "extension updated · 201.78ms · ...".
      const m = /\[extkit dev\] (?:built in ([\d.]+)ms|[a-z ]+ · ([\d.]+)ms)/.exec(line);
      if (m) builds.push({ at: performance.now(), internalMs: Number(m[1] ?? m[2]) });
    }
  }
})();

async function waitForBuilds(count: number, timeoutMs: number): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (builds.length < count && performance.now() < deadline) await Bun.sleep(5);
  if (builds.length < count) throw new Error(`no rebuild within ${timeoutMs} ms. Output so far:\n${log}`);
}

try {
  await waitForBuilds(1, 30_000);
  const first = builds[0]!.internalMs;
  // What a developer saves most: a component the pages share, the background script, and a content script.
  const targets: Record<string, string> =
    KIND === "svelte"
      ? {
          component: join(dir, "src", "components", "C7.svelte"),
          popup: join(dir, "panel", "App.svelte"),
          background: join(dir, "entrypoints", "background.ts"),
        }
      : {
          component: join(dir, "src", "components", "C7.tsx"),
          background: join(dir, "entrypoints", "background.ts"),
          contentScript: join(dir, "entrypoints", "content", "index.tsx"),
        };
  // A comment is not valid at the end of a Svelte file's markup the way it is in a script, so each file type gets its own edit.
  const editText = (file: string, i: number) => (file.endsWith(".svelte") ? `\n<!-- edit ${i} -->\n` : `// edit ${i}\n`);
  const stats = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    const r = (n: number) => Math.round(n * 10) / 10;
    return { medianMs: r(s[Math.floor(s.length / 2)]!), minMs: r(s[0]!), maxMs: r(s.at(-1)!) };
  };
  const saveToRebuilt: Record<string, ReturnType<typeof stats>> = {};
  const rebuildInternal: Record<string, ReturnType<typeof stats>> = {};
  for (const [name, target] of Object.entries(targets)) {
    const wall: number[] = [];
    const internal: number[] = [];
    for (let i = 0; i < EDITS + 2; i++) {
      await Bun.sleep(300); // let the watcher settle between saves
      const before = builds.length;
      const t0 = performance.now();
      await appendFile(target, editText(target, i));
      await waitForBuilds(before + 1, 15_000);
      if (i >= 2) {
        wall.push(builds[before]!.at - t0);
        internal.push(builds[before]!.internalMs);
      }
    }
    saveToRebuilt[name] = stats(wall);
    rebuildInternal[name] = stats(internal);
  }
  const result = {
    fixture:
      KIND === "svelte"
        ? "bench/fixture-svelte (one of 150 small Svelte components the popup imports; the popup's own component; the background script)"
        : "bench/fixture-heavy (one of 150 small components that popup and options import; the background script; a content script)",
    edits: EDITS,
    extkitRunner: EXTKIT_CLI === DIST_CLI ? "dist/cli.js" : "src/cli.ts",
    environment: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, bunVersion: Bun.version },
    firstBuildMs: first,
    saveToRebuilt,
    rebuildInternal,
  };
  console.log(JSON.stringify(result, null, 2));
  // The scheduled CI run (bench/ci.ts) reads this file.
  if (process.env.BENCH_RESULTS_DIR) await Bun.write(join(process.env.BENCH_RESULTS_DIR, KIND === "svelte" ? "dev-save-svelte.json" : "dev-save.json"), JSON.stringify(result, null, 2) + "\n");
} finally {
  proc.kill("SIGKILL");
  await reader.catch(() => {});
  await rm(work, { recursive: true, force: true });
}
