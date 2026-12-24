import { expect, test } from "bun:test";
import {
  discoverDevices,
  parseAdbDevicesOutput,
  parseHdcTargetsOutput,
  parseSimctlDevicesOutput,
} from "../src/browsers/devices";

test("parseAdbDevicesOutput handles states, models and noise", () => {
  const out = [
    "* daemon not running; starting now at tcp:5037",
    "* daemon started successfully",
    "List of devices attached",
    "R58M123ABC             device usb:1-1 product:x model:Pixel_7 device:panther transport_id:1",
    "emulator-5554          offline",
    "0123456789ABCDEF       unauthorized usb:1-2",
    "weird                  recovery",
    "",
  ].join("\n");
  const devices = parseAdbDevicesOutput(out);
  expect(devices.map((d) => [d.id, d.state])).toEqual([
    ["R58M123ABC", "connected"],
    ["emulator-5554", "offline"],
    ["0123456789ABCDEF", "unauthorized"],
    ["weird", "unknown"],
  ]);
  expect(devices[0]).toMatchObject({ model: "Pixel_7", name: "panther", platform: "android", tool: "adb" });
});

test("parseAdbDevicesOutput tolerates CRLF and empty output", () => {
  expect(parseAdbDevicesOutput("")).toEqual([]);
  expect(parseAdbDevicesOutput("List of devices attached\r\nabc\tdevice\r\n").map((d) => d.id)).toEqual(["abc"]);
});

test("parseHdcTargetsOutput ignores [Empty] and failures", () => {
  expect(parseHdcTargetsOutput("[Empty]\n")).toEqual([]);
  expect(parseHdcTargetsOutput("Fail: no hdc\n")).toEqual([]);
  const d = parseHdcTargetsOutput("7001005458323933328a01\n");
  expect(d[0]).toMatchObject({ id: "7001005458323933328a01", platform: "harmonyos", state: "connected" });
});

test("parseSimctlDevicesOutput keeps only booted devices and survives bad JSON", () => {
  const json = JSON.stringify({
    devices: {
      "iOS-18": [
        { udid: "A", name: "iPhone 16", state: "Booted" },
        { udid: "B", name: "iPhone SE", state: "Shutdown" },
        { name: "no-udid", state: "Booted" },
      ],
    },
  });
  expect(parseSimctlDevicesOutput(json).map((d) => d.id)).toEqual(["A"]);
  expect(parseSimctlDevicesOutput("not json")).toEqual([]);
});

test("discoverDevices only runs tools that exist and are requested", async () => {
  const ran: string[][] = [];
  const report = await discoverDevices({
    platform: "all",
    hostPlatform: "linux",
    which: (bin) => (bin === "adb" ? "/usr/bin/adb" : null),
    runCommand: async (cmd) => {
      ran.push(cmd);
      return { exitCode: 0, stdout: "List of devices attached\nabc\tdevice\n" };
    },
  });
  expect(report.tools).toEqual({ adb: true, hdc: false, xcrun: false });
  expect(ran).toEqual([["adb", "devices", "-l"]]);
  expect(report.devices.map((d) => d.id)).toEqual(["abc"]);
});

test("discoverDevices skips xcrun off macOS and ignores failing commands", async () => {
  const report = await discoverDevices({
    hostPlatform: "linux",
    which: () => "/bin/x",
    runCommand: async () => ({ exitCode: 1, stdout: "garbage" }),
  });
  expect(report.tools.xcrun).toBe(false);
  expect(report.devices).toEqual([]);
});

test("discoverDevices respects the platform filter", async () => {
  const ran: string[] = [];
  await discoverDevices({
    platform: "harmonyos",
    hostPlatform: "darwin",
    which: () => "/bin/x",
    runCommand: async (cmd) => {
      ran.push(cmd[0]!);
      return { exitCode: 0, stdout: "" };
    },
  });
  expect(ran).toEqual(["hdc"]);
});
