import { BrowserBinaryError } from "../../browsers/browser";
import type { parseFlags } from "../flags";

/** Everything a command needs: the parsed flags plus the raw command line. */
export type CliContext = ReturnType<typeof parseFlags> & {
  command: string;
  rawArgs: string[];
};

/** A wrong browser path is a usage error, not a crash: print the message and exit. */
export function exitOnBinaryError(err: unknown): never {
  if (err instanceof BrowserBinaryError) {
    console.error(`extkit: ${err.message}`);
    process.exit(2);
  }
  throw err;
}
