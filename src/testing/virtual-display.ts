// A display of its own for one test browser (Linux, with Xvfb installed). Browsers that share a display share its clipboard (and its focus), so tests that run in parallel
// can read what another test copied. A browser started on its own display sees only its own.
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface VirtualDisplayOptions {
  /** The screen, as `WIDTHxHEIGHT` (the depth is 24). Default: `1280x1024`. */
  size?: string;
}

export interface VirtualDisplay {
  /** What the browser's `DISPLAY` is: `:123`. */
  display: string;
  /** Stops the display. Safe to call twice. */
  stop: () => void;
}

/** Where X puts what shows a display is up. Parameters of the function exist for the tests. */
export interface VirtualDisplayEnvironment {
  platform?: NodeJS.Platform;
  /** The program (default: `Xvfb` on the PATH). */
  xvfb?: string | undefined;
  lockDir?: string;
  socketDir?: string;
  /** First display number to try (default: a random one from 100 up, so two runs rarely meet). */
  firstNumber?: number;
  waitMs?: number;
}

const SIZE = /^\d{3,5}x\d{3,5}$/;

export async function startVirtualDisplay(options: VirtualDisplayOptions = {}, env: VirtualDisplayEnvironment = {}): Promise<VirtualDisplay> {
  if ((env.platform ?? process.platform) !== "linux") {
    throw new Error("[extkit test] isolatedDisplay needs Linux with Xvfb: other systems have no display to give a browser of its own.");
  }
  const size = options.size ?? "1280x1024";
  if (!SIZE.test(size)) throw new Error(`[extkit test] isolatedDisplay: size must look like 1280x1024, not ${JSON.stringify(size)}.`);
  const program = env.xvfb ?? Bun.which("Xvfb");
  if (!program) throw new Error("[extkit test] isolatedDisplay needs Xvfb, which is not installed (Debian and Ubuntu: `apt install xvfb`).");
  const lockDir = env.lockDir ?? "/tmp";
  const socketDir = env.socketDir ?? "/tmp/.X11-unix";
  const first = env.firstNumber ?? 100 + Math.floor(Math.random() * 400);
  const waitMs = env.waitMs ?? 5000;
  let lastProblem = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    const number = first + attempt;
    // A number another X server holds (its lock file is there) is skipped.
    if (existsSync(join(lockDir, `.X${number}-lock`)) || existsSync(join(socketDir, `X${number}`))) continue;
    const proc = Bun.spawn([program, `:${number}`, "-screen", "0", `${size}x24`, "-nolisten", "tcp"], { stdout: "ignore", stderr: "pipe" });
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline && proc.exitCode === null && !existsSync(join(socketDir, `X${number}`))) await Bun.sleep(25);
    if (proc.exitCode === null && existsSync(join(socketDir, `X${number}`))) {
      let stopped = false;
      return {
        display: `:${number}`,
        stop: () => {
          if (stopped) return;
          stopped = true;
          proc.kill();
        },
      };
    }
    // It exited (the number was taken a moment ago by another run) or never came up: another number.
    lastProblem = proc.exitCode !== null ? ((await new Response(proc.stderr).text()).trim().split("\n").at(-1) ?? "") : "it did not start in time";
    proc.kill();
  }
  throw new Error(`[extkit test] isolatedDisplay: Xvfb did not start on any display number${lastProblem ? ` (${lastProblem})` : ""}.`);
}
