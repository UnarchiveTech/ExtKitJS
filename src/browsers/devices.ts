import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createAnsi, type AnsiPalette } from "../cli/ui";
import type { BrowserTarget } from "../types";

export type DevicePlatform = "android" | "ios" | "harmonyos";

export interface ConnectedDevice {
  id: string;
  platform: DevicePlatform;
  tool: "adb" | "xcrun" | "hdc";
  state: "connected" | "booted" | "offline" | "unauthorized" | "unknown";
  name?: string | undefined;
  model?: string;
}

export interface DeviceDiscoveryReport {
  tools: {
    adb: boolean;
    hdc: boolean;
    xcrun: boolean;
  };
  devices: ConnectedDevice[];
}

export type DeviceCommandRunner = (
  cmd: string[],
) => Promise<{ exitCode: number; stdout: string }>;

const defaultRunner: DeviceCommandRunner = async (cmd) => {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const stdout = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    return { exitCode, stdout };
  } catch {
    return { exitCode: 1, stdout: "" };
  }
};

export function parseAdbDevicesOutput(stdout: string): ConnectedDevice[] {
  const devices: ConnectedDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    const id = parts[0];
    const rawState = parts[1];
    if (!id || !rawState) continue;
    const modelMatch = /\bmodel:([^\s]+)/.exec(line);
    const devMatch = /\bdevice:([^\s]+)/.exec(line);
    const state: ConnectedDevice["state"] =
      rawState === "device"
        ? "connected"
        : rawState === "offline"
          ? "offline"
          : rawState === "unauthorized"
            ? "unauthorized"
            : "unknown";
    devices.push({
      id,
      platform: "android",
      tool: "adb",
      state,
      ...(modelMatch?.[1] ? { model: modelMatch[1] } : {}),
      ...(devMatch?.[1] ? { name: devMatch[1] } : {}),
    });
  }
  return devices;
}

export function parseHdcTargetsOutput(stdout: string): ConnectedDevice[] {
  const devices: ConnectedDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === "[Empty]" || line.toLowerCase().startsWith("fail")) continue;
    const parts = line.split(/\s+/);
    const id = parts[0];
    if (!id) continue;
    devices.push({
      id,
      platform: "harmonyos",
      tool: "hdc",
      state: "connected",
      ...(parts[1] ? { name: parts.slice(1).join(" ") } : {}),
    });
  }
  return devices;
}

export function parseSimctlDevicesOutput(stdout: string): ConnectedDevice[] {
  try {
    const parsed = JSON.parse(stdout) as {
      devices?: Record<string, Array<{ udid?: string; name?: string | undefined; state?: string }>>;
    };
    const out: ConnectedDevice[] = [];
    for (const list of Object.values(parsed.devices ?? {})) {
      for (const dev of list) {
        if (!dev.udid) continue;
        if (dev.state && dev.state.toLowerCase() !== "booted") continue;
        out.push({
          id: dev.udid,
          platform: "ios",
          tool: "xcrun",
          state: "booted",
          ...(dev.name ? { name: dev.name, model: dev.name } : {}),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function discoverDevices(
  options: {
    platform?: DevicePlatform | "all";
    runCommand?: DeviceCommandRunner;
    which?: (bin: string) => string | null;
    hostPlatform?: NodeJS.Platform;
  } = {},
): Promise<DeviceDiscoveryReport> {
  const run = options.runCommand ?? defaultRunner;
  const which = options.which ?? ((bin: string) => Bun.which(bin));
  const hostPlatform = options.hostPlatform ?? process.platform;
  const target = options.platform ?? "all";

  const hasAdb = Boolean(which("adb"));
  const hasHdc = Boolean(which("hdc"));
  const hasXcrun = hostPlatform === "darwin" && Boolean(which("xcrun"));

  const devices: ConnectedDevice[] = [];

  if ((target === "all" || target === "android") && hasAdb) {
    const res = await run(["adb", "devices", "-l"]);
    if (res.exitCode === 0) devices.push(...parseAdbDevicesOutput(res.stdout));
  }

  if ((target === "all" || target === "harmonyos") && hasHdc) {
    const res = await run(["hdc", "list", "targets"]);
    if (res.exitCode === 0) devices.push(...parseHdcTargetsOutput(res.stdout));
  }

  if ((target === "all" || target === "ios") && hasXcrun) {
    const res = await run(["xcrun", "simctl", "list", "devices", "booted", "-j"]);
    if (res.exitCode === 0) devices.push(...parseSimctlDevicesOutput(res.stdout));
  }

  return {
    tools: { adb: hasAdb, hdc: hasHdc, xcrun: hasXcrun },
    devices,
  };
}

export function formatDevicesReport(
  report: DeviceDiscoveryReport,
  c: AnsiPalette = createAnsi(),
): string {
  const toolStatus = [
    `adb:${report.tools.adb ? c.green("ok") : c.dim("missing")}`,
    `hdc:${report.tools.hdc ? c.green("ok") : c.dim("missing")}`,
    `xcrun:${report.tools.xcrun ? c.green("ok") : c.dim("missing")}`,
  ].join("  ");
  const lines = [
    `${c.bold("ExtKit Connected Devices")} ${c.dim(`(${report.devices.length})`)}`,
    `  ${c.dim("Toolchains:")} ${toolStatus}`,
  ];
  if (report.devices.length === 0) {
    lines.push(`  ${c.yellow("!")} No connected mobile devices or booted simulators detected.`);
    return lines.join("\n");
  }
  for (const d of report.devices) {
    const badge =
      d.state === "connected" || d.state === "booted"
        ? c.green(d.state)
        : c.yellow(d.state);
    const meta = d.model || d.name ? c.dim(` (${d.model ?? d.name})`) : "";
    lines.push(`  ${c.cyan(d.platform.padEnd(10))} ${c.bold(d.id)} ${badge}${meta}`);
  }
  return lines.join("\n");
}

export interface DiagnosticProbeResult {
  outDir: string;
  files: string[];
}

/**
 * Generates a zero-dependency physical-device diagnostic probe extension (`manifest.json`, `probe.html`, `probe.js`)
 * that tests real runtime API execution (not just property presence) on Android, HarmonyOS, and iOS devices.
 */
export async function scaffoldDiagnosticProbeExtension(
  outDir: string,
  options: { browser?: BrowserTarget | undefined } = {},
): Promise<DiagnosticProbeResult> {
  const absOut = resolve(outDir);
  await mkdir(absOut, { recursive: true });

  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: "ExtKit Device Diagnostic Probe",
    version: "1.0.0",
    description: "Probes real WebExtension runtime API behavior on physical devices.",
    action: {
      default_popup: "probe.html",
    },
    permissions: ["storage", "alarms", "tabs"],
    ...(options.browser === "firefox" || options.browser === "firefox-android"
      ? {
          browser_specific_settings: {
            gecko: { id: "probe@extkit.dev", strict_min_version: "120.0" },
          },
        }
      : {}),
  };

  const probeHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ExtKit Device Diagnostic Probe</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 12px; max-width: 560px; margin: 0 auto; }
    button { padding: 6px 12px; cursor: pointer; }
    pre { background: #111; color: #0f0; padding: 10px; border-radius: 6px; overflow: auto; font-size: 12px; }
  </style>
</head>
<body>
  <h3>ExtKit Device Diagnostic Probe</h3>
  <button id="copy">Copy JSON</button>
  <pre id="out">Running probes...</pre>
  <script src="probe.js"></script>
</body>
</html>
`;

  const probeJs = `(async () => {
  const api = globalThis.browser || globalThis.chrome;
  const results = {};
  const check = async (name, fn) => {
    try {
      const detail = await fn();
      results[name] = { status: "supported", detail };
    } catch (err) {
      results[name] = { status: "unsupported", error: String(err && err.message || err) };
    }
  };

  await check("storage.local", async () => {
    const k = "__extkit_probe";
    await api.storage.local.set({ [k]: 42 });
    const got = await api.storage.local.get(k);
    await api.storage.local.remove(k);
    if (got[k] !== 42) throw new Error("roundtrip mismatch");
    return "roundtrip ok";
  });

  await check("runtime.getPlatformInfo", async () => api.runtime.getPlatformInfo());

  await check("alarms", async () => {
    await api.alarms.create("__extkit_probe_alarm", { delayInMinutes: 5 });
    const got = await api.alarms.get("__extkit_probe_alarm");
    await api.alarms.clear("__extkit_probe_alarm");
    if (!got) throw new Error("alarm not persisted");
    return "create/get/clear ok";
  });

  await check("tabs.query", async () => {
    const tabs = await api.tabs.query({ currentWindow: true });
    return { count: Array.isArray(tabs) ? tabs.length : 0 };
  });

  for (const ns of ["sidePanel", "offscreen", "declarativeNetRequest", "scripting", "notifications", "cookies"]) {
    results[ns] = { status: api && api[ns] ? "present" : "missing" };
  }

  const report = {
    userAgent: navigator.userAgent,
    timestamp: new Date().toISOString(),
    results,
  };
  const json = JSON.stringify(report, null, 2);
  document.getElementById("out").textContent = json;
  document.getElementById("copy").addEventListener("click", () => {
    navigator.clipboard && navigator.clipboard.writeText(json);
  });
})();
`;

  const manifestPath = join(absOut, "manifest.json");
  const htmlPath = join(absOut, "probe.html");
  const jsPath = join(absOut, "probe.js");
  await Promise.all([
    Bun.write(manifestPath, JSON.stringify(manifest, null, 2) + "\n"),
    Bun.write(htmlPath, probeHtml),
    Bun.write(jsPath, probeJs),
  ]);
  return { outDir: absOut, files: [manifestPath, htmlPath, jsPath] };
}

export interface DeviceInstallOptions {
  target: string;
  outDir: string;
  deviceId?: string | undefined;
  devPort?: number;
  appName?: string;
  bundleIdentifier?: string | undefined;
  projectLocation?: string;
  dryRun?: boolean;
  runCommand?: DeviceCommandRunner;
  which?: (bin: string) => string | null;
  hostPlatform?: NodeJS.Platform;
}

export interface DeviceInstallResult {
  ok: boolean;
  target: string;
  tool: "adb" | "xcrun" | "hdc";
  deviceId?: string | undefined;
  stagedPath?: string | undefined;
  commands: string[][];
  message: string;
}

export async function installOnDevice(
  options: DeviceInstallOptions,
): Promise<DeviceInstallResult> {
  const run = options.runCommand ?? defaultRunner;
  const which = options.which ?? ((bin: string) => Bun.which(bin));
  const hostPlatform = options.hostPlatform ?? process.platform;
  const target = options.target.toLowerCase();
  const commands: string[][] = [];

  if (target === "firefox-android" || target === "android") {
    if (!which("adb")) {
      return {
        ok: false,
        target: options.target,
        tool: "adb",
        commands,
        message: "ADB (`adb`) not found in PATH. Install Android Platform Tools to deploy to Android.",
      };
    }
    const discovered = await discoverDevices({
      platform: "android",
      runCommand: run,
      which,
      hostPlatform,
    });
    const device = options.deviceId
      ? discovered.devices.find((d) => d.id === options.deviceId) ?? {
          id: options.deviceId,
          platform: "android" as const,
          tool: "adb" as const,
          state: "connected" as const,
        }
      : discovered.devices.find((d) => d.state === "connected");

    if (!device) {
      return {
        ok: false,
        target: options.target,
        tool: "adb",
        commands,
        message: "No connected Android device found via `adb devices -l`.",
      };
    }

    if (options.devPort) {
      const revCmd = ["adb", "-s", device.id, "reverse", `tcp:${options.devPort}`, `tcp:${options.devPort}`];
      commands.push(revCmd);
      if (!options.dryRun) await run(revCmd);
    }

    const hasWebExt = Boolean(which("web-ext"));
    const remoteDir = `/data/local/tmp/extkit/${basename(options.outDir) || "extension"}`;
    const installCmd = hasWebExt
      ? [
          "web-ext",
          "run",
          "--target=firefox-android",
          `--adb-device=${device.id}`,
          `--source-dir=${options.outDir}`,
        ]
      : ["adb", "-s", device.id, "push", options.outDir, remoteDir];
    commands.push(installCmd);

    if (!options.dryRun) {
      const res = await run(installCmd);
      if (res.exitCode !== 0) {
        return {
          ok: false,
          target: options.target,
          tool: "adb",
          deviceId: device.id,
          stagedPath: hasWebExt ? undefined : remoteDir,
          commands,
          message: res.stdout.trim() || `${installCmd[0]} exited with code ${res.exitCode}`,
        };
      }
    }

    return {
      ok: true,
      target: options.target,
      tool: "adb",
      deviceId: device.id,
      ...(hasWebExt ? {} : { stagedPath: remoteDir }),
      commands,
      message: options.dryRun
        ? `Dry-run: prepared Android install on ${device.id}`
        : hasWebExt
          ? `Launched Firefox for Android on ${device.id} via web-ext`
          : `Pushed extension bundle to ${device.id}:${remoteDir}`,
    };
  }

  if (target === "safari" || target === "safari-ios" || target === "ios") {
    if (hostPlatform !== "darwin") {
      return {
        ok: false,
        target: options.target,
        tool: "xcrun",
        commands,
        message: "Safari iOS/macOS wrapping and installation requires macOS with Xcode (`xcrun`).",
      };
    }
    if (!which("xcrun")) {
      return {
        ok: false,
        target: options.target,
        tool: "xcrun",
        commands,
        message: "Xcode command-line tools (`xcrun`) not found in PATH.",
      };
    }

    const appName = options.appName ?? (basename(options.outDir) || "ExtKitExtension");
    const projectLoc = options.projectLocation ?? join(options.outDir, "..", `${appName}-xcode`);
    const convertCmd = [
      "xcrun",
      "safari-web-extension-converter",
      options.outDir,
      "--app-name",
      appName,
      "--no-open",
      "--no-prompt",
      "--project-location",
      projectLoc,
      ...(options.bundleIdentifier ? ["--bundle-identifier", options.bundleIdentifier] : []),
    ];
    commands.push(convertCmd);

    if (!options.dryRun) {
      const res = await run(convertCmd);
      if (res.exitCode !== 0) {
        return {
          ok: false,
          target: options.target,
          tool: "xcrun",
          stagedPath: projectLoc,
          commands,
          message: res.stdout.trim() || `xcrun exited with code ${res.exitCode}`,
        };
      }
    }

    const discovered = await discoverDevices({
      platform: "ios",
      runCommand: run,
      which,
      hostPlatform,
    });
    const sim = options.deviceId
      ? discovered.devices.find((d) => d.id === options.deviceId)
      : discovered.devices[0];

    return {
      ok: true,
      target: options.target,
      tool: "xcrun",
      ...(sim ? { deviceId: sim.id } : {}),
      stagedPath: projectLoc,
      commands,
      message: options.dryRun
        ? `Dry-run: prepared Safari Xcode conversion at ${projectLoc}`
        : `Generated Safari Xcode project at ${projectLoc}${sim ? ` (booted simulator: ${sim.id})` : ""}`,
    };
  }

  if (target === "huawei-desktop" || target === "harmonyos" || target === "huawei") {
    if (!which("hdc")) {
      return {
        ok: false,
        target: options.target,
        tool: "hdc",
        commands,
        message: "HarmonyOS Device Connector (`hdc`) not found in PATH.",
      };
    }
    const discovered = await discoverDevices({
      platform: "harmonyos",
      runCommand: run,
      which,
      hostPlatform,
    });
    const device = options.deviceId
      ? discovered.devices.find((d) => d.id === options.deviceId) ?? {
          id: options.deviceId,
          platform: "harmonyos" as const,
          tool: "hdc" as const,
          state: "connected" as const,
        }
      : discovered.devices[0];

    if (!device) {
      return {
        ok: false,
        target: options.target,
        tool: "hdc",
        commands,
        message: "No connected HarmonyOS target found via `hdc list targets`.",
      };
    }

    if (options.devPort) {
      const rportCmd = ["hdc", "-t", device.id, "rport", `tcp:${options.devPort}`, `tcp:${options.devPort}`];
      commands.push(rportCmd);
      if (!options.dryRun) await run(rportCmd);
    }

    const remoteDir = `/data/local/tmp/extkit/${basename(options.outDir) || "extension"}`;
    const sendCmd = ["hdc", "-t", device.id, "file", "send", options.outDir, remoteDir];
    commands.push(sendCmd);

    if (!options.dryRun) {
      const res = await run(sendCmd);
      if (res.exitCode !== 0) {
        return {
          ok: false,
          target: options.target,
          tool: "hdc",
          deviceId: device.id,
          stagedPath: remoteDir,
          commands,
          message: res.stdout.trim() || `hdc exited with code ${res.exitCode}`,
        };
      }
    }

    return {
      ok: true,
      target: options.target,
      tool: "hdc",
      deviceId: device.id,
      stagedPath: remoteDir,
      commands,
      message: options.dryRun
        ? `Dry-run: prepared HarmonyOS transfer to ${device.id}:${remoteDir}`
        : `Sent extension bundle to HarmonyOS target ${device.id}:${remoteDir}`,
    };
  }

  return {
    ok: false,
    target: options.target,
    tool: "adb",
    commands,
    message: `Target "${options.target}" does not have a mobile/device install hook (supported: firefox-android, safari, huawei-desktop).`,
  };
}

export function formatDeviceInstallResult(
  res: DeviceInstallResult,
  c: AnsiPalette = createAnsi(),
): string {
  const badge = res.ok ? c.green("OK") : c.red("FAIL");
  const lines = [
    `${c.bold("ExtKit Device Install")} ${badge} ${c.dim(`(${res.target} via ${res.tool})`)}`,
    `  ${res.ok ? c.green("✔") : c.red("✖")} ${res.message}`,
  ];
  if (res.deviceId) lines.push(`  ${c.dim("Device:")} ${res.deviceId}`);
  if (res.stagedPath) lines.push(`  ${c.dim("Staged:")} ${res.stagedPath}`);
  for (const cmd of res.commands) {
    lines.push(`  ${c.dim("$")} ${cmd.join(" ")}`);
  }
  return lines.join("\n");
}
