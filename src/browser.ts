import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { WebDriverBiDiClient } from "./bidi";
import type { BrowserTarget, WebExtConfig } from "./types";

const CHROME_CANDIDATES: Record<string, string[]> = {
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ],
  linux: ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"],
};

const FIREFOX_CANDIDATES: Record<string, string[]> = {
  win32: [
    "firefox",
    ...(process.env.LOCALAPPDATA
      ? [
          join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "firefox.exe"),
          join(process.env.LOCALAPPDATA, "Mozilla Firefox", "firefox.exe"),
        ]
      : []),
    "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
    "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe",
  ],
  darwin: ["/Applications/Firefox.app/Contents/MacOS/firefox", "firefox"],
  linux: ["firefox", "firefox-esr"],
};

export function findBrowserExecutable(browser: BrowserTarget = "chrome"): string | undefined {
  const candidates =
    browser === "firefox"
      ? (FIREFOX_CANDIDATES[process.platform] ?? [])
      : browser === "chrome"
        ? (CHROME_CANDIDATES[process.platform] ?? [])
        : [];

  for (const candidate of candidates) {
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (existsSync(candidate)) return candidate;
    } else {
      const resolved = Bun.which(candidate);
      if (resolved) return resolved;
    }
  }
  return undefined;
}

async function findFreePort(): Promise<number> {
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("ok"),
  });
  const port = srv.port ?? 9222;
  srv.stop(true);
  return port;
}

/**
 * Installs an unpacked Chromium extension via Chrome DevTools Protocol (`Extensions.loadUnpacked`).
 * Requires `--remote-debugging-port` and `--enable-unsafe-extension-debugging` (Chrome 137+ / Edge 139+).
 */
export async function loadUnpackedViaCdp(
  debugPort: number,
  extensionPath: string,
  timeoutMs = 3000,
): Promise<{ id?: string; loaded: boolean }> {
  const deadline = Date.now() + timeoutMs;
  let wsUrl: string | undefined;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (res.ok) {
        const meta = (await res.json()) as { webSocketDebuggerUrl?: string };
        if (meta.webSocketDebuggerUrl) {
          wsUrl = meta.webSocketDebuggerUrl;
          break;
        }
      }
    } catch {}
    await Bun.sleep(100);
  }
  if (!wsUrl) return { loaded: false };

  const client = await WebDriverBiDiClient.connect(wsUrl, timeoutMs);
  try {
    const res = await client.send<{ id?: string }>("Extensions.loadUnpacked", {
      path: extensionPath,
    });
    return { id: res?.id, loaded: true };
  } finally {
    client.close();
  }
}

/**
 * Installs an unpacked Firefox extension via WebDriver BiDi (`webExtension.install`).
 */
export async function installFirefoxViaBiDi(
  debugPort: number,
  extensionPath: string,
  timeoutMs = 3000,
): Promise<{ id?: string; loaded: boolean }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const client = await WebDriverBiDiClient.connect(
        `ws://127.0.0.1:${debugPort}/session`,
        400,
      );
      try {
        await client.send("session.new", { capabilities: {} }).catch(() => {});
        const res = await client.installExtension({ type: "path", value: extensionPath });
        return { id: res.extension, loaded: true };
      } finally {
        client.close();
      }
    } catch {}
    await Bun.sleep(150);
  }
  return { loaded: false };
}

export async function launchExtensionBrowser(
  rootDir: string,
  outDir: string,
  browser: BrowserTarget = "chrome",
  devReloadPort?: number,
  options?: { profileDir?: string; webExt?: WebExtConfig; companionExtensions?: string[] },
): Promise<{ pid: number; kill: () => void; extensionId?: string; debugPort?: number; profileDir?: string } | undefined> {
  if (options?.webExt?.disabled) return undefined;
  if (browser === "firefox-android") {
    const adb = Bun.which("adb");
    if (!adb) {
      console.warn("[extkit dev] `adb` not found in PATH; connect Android device with USB debugging enabled.");
      return undefined;
    }
    const devicesProc = Bun.spawn([adb, "devices"], { stdout: "pipe", stderr: "ignore" });
    const devicesOut = await new Response(devicesProc.stdout).text();
    const hasDevice = devicesOut
      .split(/\r?\n/)
      .slice(1)
      .some((line) => /\tdevice\b/.test(line));
    if (!hasDevice) {
      console.warn("[extkit dev] No connected Android device found via `adb devices`.");
      return undefined;
    }
    if (devReloadPort) {
      await Bun.spawn([adb, "reverse", `tcp:${devReloadPort}`, `tcp:${devReloadPort}`], {
        stdout: "ignore",
        stderr: "ignore",
      }).exited;
    }
    const pushExit = await Bun.spawn([adb, "push", outDir, "/data/local/tmp/bunext-extension"], {
      stdout: "ignore",
      stderr: "ignore",
    }).exited;
    if (pushExit !== 0) {
      throw new Error(`[extkit] adb push failed with exit code ${pushExit}.`);
    }
    const launchExit = await Bun.spawn(
      [
        adb,
        "shell",
        "am",
        "start",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        "about:debugging",
        "org.mozilla.firefox",
      ],
      { stdout: "ignore", stderr: "ignore" },
    ).exited;
    if (launchExit !== 0) {
      throw new Error(`[extkit] adb am start failed with exit code ${launchExit}.`);
    }
    return {
      pid: 0,
      kill: () => {},
    };
  }

  const webExt = options?.webExt;
  const exe = webExt?.binaries?.[browser] ?? findBrowserExecutable(browser);
  if (!exe) return undefined;

  const explicitProfile =
    browser === "firefox" ? webExt?.firefoxProfile : webExt?.chromiumProfile;
  const profileDir =
    options?.profileDir ??
    explicitProfile ??
    join(rootDir, ".bunext", `profile-${browser}`);
  await mkdir(profileDir, { recursive: true });
  if (browser === "firefox" && webExt?.firefoxPrefs && Object.keys(webExt.firefoxPrefs).length > 0) {
    const prefsText = Object.entries(webExt.firefoxPrefs)
      .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join("\n");
    await Bun.write(join(profileDir, "user.js"), prefsText + "\n");
  }
  const activePortFile = join(profileDir, "DevToolsActivePort");
  if (browser !== "firefox" && existsSync(activePortFile)) {
    await Bun.file(activePortFile).delete().catch(() => {});
  }
  let debugPort = browser === "firefox" ? await findFreePort() : 0;

  const companionDirs = (options?.companionExtensions ?? [])
    .map((p) => (p.startsWith("/") || /^[A-Za-z]:/.test(p) ? p : join(rootDir, p)))
    .filter((p) => existsSync(p));
  const loadExtValue = [outDir, ...companionDirs].join(",");

  const args =
    browser === "firefox"
      ? [
          "-profile",
          profileDir,
          "-no-remote",
          "-new-instance",
          "--remote-debugging-port",
          String(debugPort),
          ...(webExt?.openConsole || webExt?.openDevtools ? ["-jsconsole"] : []),
          ...(webExt?.startUrls?.length ? webExt.startUrls : ["about:debugging#/runtime/this-firefox"]),
        ]
      : [
          `--user-data-dir=${profileDir}`,
          "--remote-debugging-port=0",
          "--enable-unsafe-extension-debugging",
          `--load-extension=${loadExtValue}`,
          "--no-first-run",
          "--no-default-browser-check",
          ...(webExt?.openDevtools ? ["--auto-open-devtools-for-tabs"] : []),
          ...(webExt?.chromiumArgs ?? []),
          ...(webExt?.startUrls ?? []),
        ];

  const proc = Bun.spawn([exe, ...args], { stdout: "ignore", stderr: "ignore" });
  let extensionId: string | undefined;

  if (browser !== "firefox") {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (existsSync(activePortFile)) {
        const text = await Bun.file(activePortFile).text().catch(() => "");
        const parsed = Number(text.split(/\r?\n/)[0]?.trim());
        if (Number.isFinite(parsed) && parsed > 0) {
          debugPort = parsed;
          break;
        }
      }
      await Bun.sleep(50);
    }
  }

  try {
    if (browser === "firefox") {
      const res = await installFirefoxViaBiDi(debugPort, outDir);
      extensionId = res.id;
    } else if (browser === "chrome") {
      const res = await loadUnpackedViaCdp(debugPort, outDir);
      extensionId = res.id;
      if (!res.loaded && !exe.toLowerCase().includes("chromium") && !exe.toLowerCase().includes("testing")) {
        console.warn(
          "[extkit dev] Note: Branded Chrome/Edge 137+ ignores --load-extension; if CDP loadUnpacked didn't attach, load dist/ via chrome://extensions.",
        );
      }
    }
  } catch {
    // Non-fatal: browser remains open even if remote debugging handshake fails
  }

  return {
    pid: proc.pid,
    extensionId,
    debugPort,
    profileDir,
    kill: () => proc.kill(),
  };
}

/**
 * Builds an extension and launches a browser instance with it loaded (for E2E scripts / `extkit start`).
 */
export async function runExtension(
  rootDir = process.cwd(),
  options: { browser?: BrowserTarget; manifestVersion?: 2 | 3 } = {},
) {
  const { buildExtension } = await import("./build");
  const build = await buildExtension(rootDir, options);
  const launched = await launchExtensionBrowser(rootDir, build.outDir, build.browser);
  return {
    build,
    browserPid: launched?.pid,
    extensionId: launched?.extensionId,
    debugPort: launched?.debugPort,
    stop: () => launched?.kill(),
  };
}
