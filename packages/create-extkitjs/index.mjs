#!/usr/bin/env node
// `bun create extkitjs my-ext` (and `npm create extkitjs`, `pnpm create extkitjs`) run this file.
// It does one thing: run `extkit init` with the same arguments, using the extkitjs package this one depends on.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

let launcher;
try {
  launcher = join(dirname(require.resolve("extkitjs/package.json")), "bin", "extkit.mjs");
} catch {
  process.stderr.write("create-extkitjs: the extkitjs package is missing. Run `bunx extkitjs@canary init` instead.\n");
  process.exit(1);
}

const child = spawn(process.execPath, [launcher, "init", ...process.argv.slice(2)], { stdio: "inherit" });
child.on("error", (err) => {
  process.stderr.write(`create-extkitjs: could not start extkit (${err.message})\n`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
