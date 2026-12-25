import { expect, test } from "bun:test";
import { formatDeviceInstallResult, installOnDevice, type DeviceCommandRunner } from "../src/browsers/devices";
import { createAnsi } from "../src/cli/ui";

const ADB = "List of devices attached\nemulator-5554\tdevice product:sdk model:Pixel_7 device:generic\n";
const SIMCTL = JSON.stringify({ devices: { "iOS 18": [{ udid: "SIM-1", name: "iPhone 16", state: "Booted" }] } });

/** A runner that records every command and answers the discovery commands; `fail` makes the named command exit 1. */
function fake(options: { fail?: string; adb?: string; hdc?: string } = {}) {
  const seen: string[][] = [];
  const run: DeviceCommandRunner = async (cmd) => {
    seen.push(cmd);
    if (options.fail && cmd.join(" ").includes(options.fail)) return { exitCode: 1, stdout: "boom\n" };
    if (cmd[0] === "adb" && cmd[1] === "devices") return { exitCode: 0, stdout: options.adb ?? ADB };
    if (cmd[0] === "hdc" && cmd[1] === "list") return { exitCode: 0, stdout: options.hdc ?? "HDC-1 phone\n" };
    if (cmd[0] === "xcrun" && cmd[1] === "simctl") return { exitCode: 0, stdout: SIMCTL };
    return { exitCode: 0, stdout: "" };
  };
  return { run, seen };
}
const has = (...tools: string[]) => (bin: string) => (tools.includes(bin) ? `/bin/${bin}` : null);

test("Android: reverses the dev port, pushes the bundle, or uses web-ext when it exists", async () => {
  const { run, seen } = fake();
  const pushed = await installOnDevice({ target: "android", outDir: "/o/dist", devPort: 5173, runCommand: run, which: has("adb"), hostPlatform: "linux" });
  expect(pushed.ok).toBe(true);
  expect(pushed.deviceId).toBe("emulator-5554");
  expect(pushed.message).toContain("Pushed extension bundle");
  expect(seen.some((c) => c.join(" ") === "adb -s emulator-5554 reverse tcp:5173 tcp:5173")).toBe(true);
  expect(seen.some((c) => c[3] === "push")).toBe(true);

  const webExt = await installOnDevice({ target: "firefox-android", outDir: "/o/dist", runCommand: fake().run, which: has("adb", "web-ext"), hostPlatform: "linux" });
  expect(webExt.message).toContain("via web-ext");
  expect(webExt.stagedPath).toBeUndefined();

  const dry = fake();
  const dryRun = await installOnDevice({ target: "android", outDir: "/o/dist", devPort: 1, dryRun: true, runCommand: dry.run, which: has("adb"), hostPlatform: "linux" });
  expect(dryRun.message).toContain("Dry-run");
  expect(dryRun.commands.length).toBe(2);
  expect(dry.seen.every((c) => c[1] === "devices")).toBe(true);
});

test("Android: says what is missing or what failed", async () => {
  const noAdb = await installOnDevice({ target: "android", outDir: "/o", runCommand: fake().run, which: has(), hostPlatform: "linux" });
  expect(noAdb.ok).toBe(false);
  expect(noAdb.message).toContain("ADB");
  const noDevice = await installOnDevice({ target: "android", outDir: "/o", runCommand: fake({ adb: "List of devices attached\n" }).run, which: has("adb"), hostPlatform: "linux" });
  expect(noDevice.message).toContain("No connected Android device");
  const named = await installOnDevice({ target: "android", outDir: "/o", deviceId: "other", runCommand: fake().run, which: has("adb"), hostPlatform: "linux" });
  expect(named.deviceId).toBe("other");
  const failed = await installOnDevice({ target: "android", outDir: "/o", runCommand: fake({ fail: "push" }).run, which: has("adb"), hostPlatform: "linux" });
  expect(failed.ok).toBe(false);
  expect(failed.message).toBe("boom");
});

test("Safari: needs macOS and xcrun, converts the extension, and names the booted simulator", async () => {
  const notMac = await installOnDevice({ target: "safari", outDir: "/o/dist", runCommand: fake().run, which: has("xcrun"), hostPlatform: "linux" });
  expect(notMac.message).toContain("requires macOS");
  const noXcrun = await installOnDevice({ target: "ios", outDir: "/o/dist", runCommand: fake().run, which: has(), hostPlatform: "darwin" });
  expect(noXcrun.message).toContain("xcrun");
  const { run, seen } = fake();
  const ok = await installOnDevice({ target: "safari", outDir: "/o/dist", appName: "App", bundleIdentifier: "com.x.app", runCommand: run, which: has("xcrun"), hostPlatform: "darwin" });
  expect(ok.ok).toBe(true);
  expect(ok.deviceId).toBe("SIM-1");
  expect(ok.message).toContain("booted simulator: SIM-1");
  expect(seen[0]).toContain("com.x.app");
  const dry = await installOnDevice({ target: "safari", outDir: "/o/dist", dryRun: true, projectLocation: "/o/x", runCommand: fake().run, which: has("xcrun"), hostPlatform: "darwin" });
  expect(dry.message).toContain("Dry-run");
  expect(dry.stagedPath).toBe("/o/x");
  const failed = await installOnDevice({ target: "safari", outDir: "/o/dist", runCommand: fake({ fail: "converter" }).run, which: has("xcrun"), hostPlatform: "darwin" });
  expect(failed.ok).toBe(false);
  expect(failed.message).toBe("boom");
});

test("HarmonyOS: forwards the port and sends the bundle", async () => {
  const noHdc = await installOnDevice({ target: "harmonyos", outDir: "/o", runCommand: fake().run, which: has(), hostPlatform: "linux" });
  expect(noHdc.message).toContain("hdc");
  const none = await installOnDevice({ target: "huawei", outDir: "/o", runCommand: fake({ hdc: "[Empty]\n" }).run, which: has("hdc"), hostPlatform: "linux" });
  expect(none.message).toContain("No connected HarmonyOS");
  const { run, seen } = fake();
  const ok = await installOnDevice({ target: "huawei-desktop", outDir: "/o/dist", devPort: 9, runCommand: run, which: has("hdc"), hostPlatform: "linux" });
  expect(ok.ok).toBe(true);
  expect(ok.message).toContain("Sent extension bundle");
  expect(seen.some((c) => c.includes("rport"))).toBe(true);
  const dry = await installOnDevice({ target: "harmonyos", outDir: "/o/dist", dryRun: true, deviceId: "T1", runCommand: fake().run, which: has("hdc"), hostPlatform: "linux" });
  expect(dry.message).toContain("Dry-run");
  const failed = await installOnDevice({ target: "harmonyos", outDir: "/o/dist", runCommand: fake({ fail: "file send" }).run, which: has("hdc"), hostPlatform: "linux" });
  expect(failed.ok).toBe(false);
});

test("an unsupported target is refused, and the result prints with its commands", async () => {
  const res = await installOnDevice({ target: "chrome", outDir: "/o" });
  expect(res.ok).toBe(false);
  expect(res.message).toContain("does not have a mobile/device install hook");
  const text = formatDeviceInstallResult(
    { ok: true, target: "android", tool: "adb", deviceId: "d1", stagedPath: "/x", commands: [["adb", "push"]], message: "done" },
    createAnsi(false),
  );
  expect(text).toContain("OK");
  expect(text).toContain("Device: d1");
  expect(text).toContain("Staged: /x");
  expect(text).toContain("$ adb push");
});
