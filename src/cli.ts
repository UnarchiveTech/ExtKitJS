#!/usr/bin/env bun
import pkg from "../package.json";
import { parseFlags } from "./cli/flags";
import { commandHandlers } from "./cli/commands";
import type { CliContext } from "./cli/commands/context";
import { aiHelp, closestCommand, describeError, formatCommandHelp, formatHelp, formatShortHelp } from "./cli/help";

const rawArgs = Bun.argv.slice(2);
const command = rawArgs[0] ?? "help";

const wantsHelp =
  command === "help" ||
  command === "--help" ||
  command === "-h" ||
  rawArgs.includes("--help") ||
  rawArgs.includes("-h");
const isPassthrough = command === "test" || wantsHelp;

if (rawArgs.includes("--ai-help")) {
  console.log(JSON.stringify(aiHelp(), null, 2));
} else if (wantsHelp || command === "help") {
  // `extkit help build` and `extkit build --help` both mean the help for build.
  const topic = command === "help" ? rawArgs.slice(1).find((a) => !a.startsWith("-")) : rawArgs.find((a, i) => i === 0 && !a.startsWith("-"));
  const detail = topic ? formatCommandHelp(topic) : undefined;
  // `extkit check --help` for a command that does not exist is an error with a suggestion, not the main help screen.
  if (topic && !detail) {
    const near = closestCommand(topic, Object.keys(commandHandlers));
    console.error(`No command "${topic}".${near ? ` Did you mean "${near}"?` : ""} Run \`extkit help --all\` for the list.`);
    process.exit(2);
  }
  console.log(detail ?? (rawArgs.includes("--all") ? formatHelp() : formatShortHelp()));
} else if (command === "version" || command === "--version" || command === "-v") {
  console.log(`extkit v${pkg.version}`);
} else {
  const load = Object.hasOwn(commandHandlers, command) ? commandHandlers[command] : undefined;
  if (!load) {
    const near = closestCommand(command, Object.keys(commandHandlers));
    console.error(`Unknown command: "${command}".${near ? ` Did you mean "${near}"?` : ""} Run \`extkit --help\` for usage.`);
    process.exit(2);
  }
  try {
    // `extkit test` hands its arguments to bun test (its `-t` is a name filter, not --template) and reads the few of
    // its own itself, so the shared flag parser does not see them.
    const ctx: CliContext = { ...parseFlags(command, command === "test" && !wantsHelp ? [] : rawArgs.slice(1), isPassthrough), command, rawArgs };
    // `--app` reaches every command through the environment, so the config of each of them lays out the same app.
    if (ctx.app) process.env["EXTKIT_APP"] = ctx.app;
    await (await load())(ctx);
  } catch (err) {
    // An expected failure (a missing folder, a bad flag, a refused overwrite) is one line, not a stack with Bun's
    // source excerpt. EXTKIT_DEBUG=1 brings the stack back.
    console.error(`extkit ${command}: ${describeError(err)}`);
    if (process.env.EXTKIT_DEBUG === "1" && err instanceof Error && err.stack) console.error(err.stack);
    else console.error("(set EXTKIT_DEBUG=1 for the stack trace)");
    process.exit(1);
  }
}
