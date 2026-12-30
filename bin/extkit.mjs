#!/usr/bin/env node
// Runtime-agnostic launcher for the `extkit` / `extkitjs` commands.
//
// The toolchain itself is Bun-native. This tiny file runs on plain Node (so `npx extkitjs ...`
// works from npm scripts and CI images that only ship Node) and hands over to Bun, or explains
// how to install it.
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NO_BUN_MESSAGE, resolveBun } from "./resolve-bun.mjs";
import { runtimeWarning } from "./runtime-note.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "..", "dist", "cli.js");
const runningOnBun = typeof globalThis.Bun !== "undefined";

if (runningOnBun && process.env.EXTKIT_LAUNCHER_FORCE_SPAWN !== "1") {
  // Already on Bun: no extra process.
  await import(pathToFileURL(cliPath).href);
} else {
  const warning = runtimeWarning();
  if (warning) process.stderr.write(warning);
  const bun = resolveBun();
  if (!bun) {
    process.stderr.write(NO_BUN_MESSAGE);
    process.exit(127);
  }
  const child = spawn(bun, [cliPath, ...process.argv.slice(2)], { stdio: "inherit" });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => child.kill(sig));
  }
  child.on("error", (err) => {
    process.stderr.write(`extkit: failed to start Bun (${err.message})\n`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    // Our own signal handlers are still registered, so killing ourselves with the same signal would not end the process:
    // exit with the shell convention for a signal (128 + its number) instead.
    if (signal) process.exit(128 + (osConstants.signals[signal] ?? 1));
    else process.exit(code ?? 1);
  });
}
