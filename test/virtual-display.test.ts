// The display of its own for a test browser: the choice of a number, the size, the errors, and the stop, with a stand-in for Xvfb (no X server is needed).
import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startVirtualDisplay } from "../src/testing/virtual-display";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

/** A program that behaves like Xvfb as far as the helper can tell: it makes the socket of the display it is given and waits. */
async function fakeXvfb(socketDir: string, options: { failOn?: string } = {}): Promise<{ program: string; calls: string }> {
  const root = await mkdtemp(join(tmpdir(), "extkit-xvfb-"));
  dirs.push(root);
  const calls = join(root, "calls.txt");
  const program = join(root, "Xvfb");
  await Bun.write(
    program,
    `#!/bin/sh\necho "$@" >> ${calls}\n${options.failOn ? `if [ "$1" = ":${options.failOn}" ]; then echo "Server is already active for display ${options.failOn}" >&2; exit 1; fi\n` : ""}touch ${socketDir}/X\${1#:}\nexec sleep 30\n`,
  );
  await chmod(program, 0o755);
  return { program, calls };
}

const onWindows = process.platform === "win32"; // the stand-in is a shell script, and Xvfb is Linux-only
test.skipIf(onWindows)("a display starts on a free number with the size asked for, and stops", async () => {
  const socketDir = await mkdtemp(join(tmpdir(), "extkit-x11-"));
  dirs.push(socketDir);
  const lockDir = await mkdtemp(join(tmpdir(), "extkit-xlock-"));
  dirs.push(lockDir);
  await Bun.write(join(lockDir, ".X200-lock"), "123"); // taken: skipped
  const { program, calls } = await fakeXvfb(socketDir);
  const display = await startVirtualDisplay({ size: "800x600" }, { platform: "linux", xvfb: program, lockDir, socketDir, firstNumber: 200 });
  expect(display.display).toBe(":201");
  expect(existsSync(join(socketDir, "X201"))).toBe(true);
  expect(await Bun.file(calls).text()).toBe(":201 -screen 0 800x600x24 -nolisten tcp\n");
  display.stop();
  display.stop(); // twice is fine
});

test.skipIf(onWindows)("a number that another run took a moment ago is passed over", async () => {
  const socketDir = await mkdtemp(join(tmpdir(), "extkit-x11-"));
  dirs.push(socketDir);
  const lockDir = await mkdtemp(join(tmpdir(), "extkit-xlock-"));
  dirs.push(lockDir);
  const { program } = await fakeXvfb(socketDir, { failOn: "300" });
  const display = await startVirtualDisplay({}, { platform: "linux", xvfb: program, lockDir, socketDir, firstNumber: 300 });
  expect(display.display).toBe(":301");
  display.stop();
});

test("it says why it cannot start: not Linux, no Xvfb, a size that is not one", async () => {
  await expect(startVirtualDisplay({}, { platform: "darwin" })).rejects.toThrow("needs Linux with Xvfb");
  await expect(startVirtualDisplay({}, { platform: "linux", xvfb: "" })).rejects.toThrow(/needs Xvfb|did not start/);
  await expect(startVirtualDisplay({ size: "big" }, { platform: "linux", xvfb: "/bin/true" })).rejects.toThrow("size must look like 1280x1024");
});
