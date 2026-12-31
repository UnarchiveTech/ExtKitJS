import { existsSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { killBrowserNow, sweepProfile, trackBrowser } from "./reaper";
import { WebDriverBiDiClient } from "./bidi";
import { browsersCacheDir as browsersCacheDirFor, findManagedBrowser } from "./install";
import type { BrowserTarget, WebExtConfig } from "../types";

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

/** Where Edge installs itself. Before this list, `-b edge` found no browser at all unless a path was configured. */
const EDGE_CANDIDATES: Record<string, string[]> = {
  win32: [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
  darwin: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  linux: ["microsoft-edge", "microsoft-edge-stable"],
};

const OPERA_CANDIDATES: Record<string, string[]> = {
  win32: [
    ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, "Programs", "Opera", "opera.exe")] : []),
    "C:\\Program Files\\Opera\\opera.exe",
    "C:\\Program Files (x86)\\Opera\\opera.exe",
  ],
  darwin: ["/Applications/Opera.app/Contents/MacOS/Opera"],
  linux: ["opera", "opera-stable"],
};

/** Ladybird has no installer on Windows; on macOS the app bundle holds the `ladybird` executable. */
const LADYBIRD_CANDIDATES: Record<string, string[]> = {
  darwin: ["/Applications/Ladybird.app/Contents/MacOS/ladybird"],
  linux: ["ladybird"],
};

/** The places a browser installs itself on a system (paths, or command names looked up in PATH). */
export function systemBrowserCandidates(browser: BrowserTarget, platform: string = process.platform): string[] {
  const table =
    browser === "firefox"
      ? FIREFOX_CANDIDATES
      : browser === "chrome"
        ? CHROME_CANDIDATES
        : browser === "edge"
          ? EDGE_CANDIDATES
          : browser === "opera"
            ? OPERA_CANDIDATES
            : browser === "ladybird"
              ? LADYBIRD_CANDIDATES
              : undefined;
  return table?.[platform] ?? [];
}

export function findBrowserExecutable(browser: BrowserTarget = "chrome"): string | undefined {
  const candidates = systemBrowserCandidates(browser);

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

export type BrowserFamily = "chromium" | "gecko";
export type BrowserBinarySource = "flag" | "extkit-env" | "config" | "env" | "managed" | "system";

export interface ResolvedBrowserBinary {
  path: string;
  source: BrowserBinarySource;
  /** The flag, config key or variable that supplied `path` (for messages). */
  origin: string;
}

/** Chromium covers Chrome, Edge and Opera; Gecko covers Firefox. */
export function browserFamily(browser: BrowserTarget): BrowserFamily | undefined {
  if (browser === "chrome" || browser === "edge" || browser === "opera") return "chromium";
  if (browser === "firefox") return "gecko";
  return undefined;
}

const FLAG_NAME: Record<BrowserFamily, string> = {
  chromium: "--chromium-binary",
  gecko: "--gecko-binary",
};
/** Set by the CLI so child processes (`extkit test`) inherit the flag. Same priority as the flag. */
const EXTKIT_ENV: Record<BrowserFamily, string> = {
  chromium: "EXTKIT_CHROMIUM_BINARY",
  gecko: "EXTKIT_GECKO_BINARY",
};
const GENERIC_ENV: Record<BrowserFamily, string[]> = {
  chromium: ["CHROME_FOR_TESTING_PATH", "CHROMIUM_BINARY", "CHROME_BINARY"],
  gecko: ["FIREFOX_BINARY"],
};

export class BrowserBinaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserBinaryError";
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Picks the browser executable. Order, first hit wins:
 *
 * 1. `--chromium-binary` / `--gecko-binary` (`options.flag`, or `EXTKIT_CHROMIUM_BINARY` / `EXTKIT_GECKO_BINARY`)
 * 2. `webExt.binaries.<browser>` in the project config
 * 3. `CHROME_FOR_TESTING_PATH`, `CHROMIUM_BINARY`, `CHROME_BINARY` (Edge also `EDGE_BINARY`) / `FIREFOX_BINARY`
 * 4. A browser installed with `extkit install-browser chrome|firefox` (the newest one in extkit's browser cache)
 * 5. A browser found in the usual system locations
 *
 * A path given by 1-3 that does not exist **stops with an error** that names the path and where it
 * came from, instead of silently falling back to a different browser.
 */
export function resolveBrowserBinary(
  browser: BrowserTarget,
  options: {
    flag?: string | undefined;
    webExt?: WebExtConfig | undefined;
    rootDir?: string;
    cwd?: string | undefined;
    env?: NodeJS.ProcessEnv;
    isFile?: (path: string) => boolean;
    findSystem?: (browser: BrowserTarget) => string | undefined;
    findManaged?: (family: BrowserFamily) => string | undefined;
  } = {},
): ResolvedBrowserBinary | undefined {
  const env = options.env ?? process.env;
  const exists = options.isFile ?? isFile;
  const family = browserFamily(browser);
  const cwd = options.cwd ?? process.cwd();
  const rootDir = options.rootDir ?? cwd;

  const candidates: Array<Omit<ResolvedBrowserBinary, "path"> & { raw: string; base: string }> = [];
  const add = (raw: string | undefined, source: BrowserBinarySource, origin: string, base: string) => {
    if (raw && raw.trim()) candidates.push({ raw: raw.trim(), source, origin, base });
  };
  if (family) {
    add(options.flag, "flag", FLAG_NAME[family], cwd);
    add(env[EXTKIT_ENV[family]], "extkit-env", EXTKIT_ENV[family], cwd);
  }
  if (browser === "ladybird") {
    add(env.EXTKIT_LADYBIRD_BINARY, "extkit-env", "EXTKIT_LADYBIRD_BINARY", cwd);
    add(env.LADYBIRD_BINARY, "env", "LADYBIRD_BINARY", cwd);
  }
  add(options.webExt?.binaries?.[browser], "config", `webExt.binaries.${browser}`, rootDir);
  if (family) {
    const names = browser === "edge" ? ["EDGE_BINARY", ...GENERIC_ENV.chromium] : GENERIC_ENV[family];
    for (const name of names) add(env[name], "env", name, cwd);
  }

  const first = candidates[0];
  if (first) {
    const path = resolve(first.base, first.raw);
    if (!exists(path)) {
      const sourceLabel =
        first.source === "flag"
          ? `the ${first.origin} flag`
          : first.source === "config"
            ? `\`${first.origin}\` in your config`
            : `the ${first.origin} environment variable`;
      throw new BrowserBinaryError(
        `Browser executable not found: "${path}" (set by ${sourceLabel}). ` +
          `Fix the path, or remove it to use another source (flag, config, environment variable, then the system browser).`,
      );
    }
    return { path, source: first.source, origin: first.origin };
  }

  // Edge and Opera: an installed one wins over the Chrome for Testing that extkit installs, which only stands in
  // for them when none is found (launchExtensionBrowser says so).
  const lookupSystem = options.findSystem ?? findBrowserExecutable;
  if (browser === "edge" || browser === "opera") {
    const installed = lookupSystem(browser);
    if (installed) return { path: installed, source: "system", origin: "system" };
  }
  if (family) {
    const managed = options.findManaged
      ? options.findManaged(family)
      : findManagedBrowser(family, browsersCacheDirFor(env))?.executable;
    if (managed) return { path: managed, source: "managed", origin: "extkit install-browser" };
  }

  const system = lookupSystem(browser);
  return system ? { path: system, source: "system", origin: "system" } : undefined;
}

/**
 * The port Firefox chose for its WebDriver BiDi server. Started with `--remote-debugging-port 0`, Firefox picks a free port itself and writes it to
 * `WebDriverBiDiServer.json` in the profile, so two Firefoxes started at once cannot be given the same number (a port found free and handed over later can be taken
 * in between). Waits until the file is there; 0 if the browser quit first or it never appeared.
 */
export async function readFirefoxBidiPort(profileDir: string, alive: () => boolean, timeoutMs = 60_000, output: () => string = () => ""): Promise<number> {
  const file = join(profileDir, "WebDriverBiDiServer.json");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && alive()) {
    // Firefox also says it on its error output ("WebDriver BiDi listening on ws://127.0.0.1:PORT"), which can come before the file on a busy machine.
    const said = Number(/WebDriver BiDi listening on ws:\/\/[^:\s]+:(\d+)/.exec(output())?.[1]);
    if (Number.isInteger(said) && said > 0) return said;
    const text = await Bun.file(file).text().catch(() => "");
    try {
      const port = Number((JSON.parse(text) as { ws_port?: unknown }).ws_port);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      /* not written yet, or half written */
    }
    await Bun.sleep(50);
  }
  return 0;
}

/**
 * Installs an unpacked Chromium extension via Chrome DevTools Protocol (`Extensions.loadUnpacked`).
 * Requires `--remote-debugging-port` and `--enable-unsafe-extension-debugging` (Chrome 137+ / Edge 139+).
 */
export async function loadUnpackedViaCdp(
  debugPort: number,
  extensionPath: string,
  timeoutMs = 3000,
  /** Returns false once the browser has exited: there is nothing left to wait for. */
  isAlive: () => boolean = () => true,
): Promise<{ id?: string | undefined; loaded: boolean; /** Why the browser did not take the extension. */ error?: string }> {
  const deadline = Date.now() + timeoutMs;
  let wsUrl: string | undefined;
  while (Date.now() < deadline && isAlive()) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (res.ok) {
        const meta = (await res.json()) as { webSocketDebuggerUrl?: string };
        if (meta.webSocketDebuggerUrl) {
          wsUrl = meta.webSocketDebuggerUrl;
          break;
        }
      }
    } catch { /* ignore */ }
    await Bun.sleep(100);
  }
  if (!wsUrl) return { loaded: false, error: `no DevTools endpoint on port ${debugPort} after ${Math.round(timeoutMs / 1000)}s` };

  try {
    const client = await WebDriverBiDiClient.connect(wsUrl, timeoutMs);
    try {
      const res = await client.send<{ id?: string | undefined }>("Extensions.loadUnpacked", {
        path: extensionPath,
      });
      return { id: res?.id, loaded: true };
    } finally {
      client.close();
    }
  } catch (err) {
    return { loaded: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Has Chrome read an already-loaded unpacked extension from disk again, by loading it again over DevTools.
 *
 * Two things in Chrome need this, both seen in Chrome 159:
 * - dev reuses a browser profile between runs so logins survive, and Chrome starts the extension's service worker from
 *   the script it ran last time. That copy has the previous session's dev-server port in it, so it calls a server that is
 *   gone and a save reloads nothing.
 * - Chrome keeps its own copy of a manifest content script from the moment the extension loads. Live reload injects the new
 *   code into open tabs, but the next page load would bring the old copy back.
 * Loading again refreshes both and keeps the extension's storage. `chrome.runtime.reload()` does not do this job: from
 * the extension's own worker it left the extension switched off for many seconds.
 * Waits `delayMs` first (a load that races the one in progress is ignored). Returns whether Chrome loaded it. Never throws.
 */
export async function refreshUnpackedExtension(debugPort: number, extensionPath: string, delayMs = 1500): Promise<boolean> {
  if (delayMs > 0) await Bun.sleep(delayMs);
  try {
    return (await loadUnpackedViaCdp(debugPort, extensionPath, 3000)).loaded;
  } catch {
    return false;
  }
}

/**
 * Reloads every ordinary web page (http, https, file) open in a Chromium browser, so the content script the extension now
 * has is the one that runs. Used when the extension's worker was not connected to hear about a content update, so nobody
 * injected it into the open tabs. Returns how many pages it reloaded. Never throws.
 */
export async function reloadWebPages(debugPort: number): Promise<number> {
  let reloaded = 0;
  try {
    const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as PageTarget[];
    for (const t of targets) {
      if (t.type !== "page" || !t.webSocketDebuggerUrl || !/^(https?|file):/i.test(t.url)) continue;
      try {
        const client = await WebDriverBiDiClient.connect(t.webSocketDebuggerUrl, 3000);
        try {
          await client.send("Page.reload", {});
          reloaded++;
        } finally {
          client.close();
        }
      } catch { /* a tab that closed meanwhile */ }
    }
  } catch { /* the browser is gone */ }
  return reloaded;
}

/**
 * Installs an unpacked Firefox extension via WebDriver BiDi (`webExtension.install`).
 */
/** The message for a browser that quit right after extkit started it. */
export function describeBrowserExit(exe: string, code: number | null): string {
  return `[extkit dev] The browser quit as soon as it started (exit code ${code ?? "unknown"}): ${exe}. Run again with EXTKIT_DEBUG=1 and read .extkit/browser.log to see why. On a machine with no screen, set MOZ_HEADLESS=1 for Firefox or pass --headless=new through webExt.chromiumArgs for Chrome.`;
}

/** How long to wait for a starting Firefox to open its debugging port. A first start on a slow machine takes several seconds. */
export const FIREFOX_INSTALL_WAIT_MS = 20_000;

interface PageTarget {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

/** The tab `navigate` and `eval` act on: the first ordinary page, not an extension page or DevTools. */
export function pickPageTarget(targets: PageTarget[]): PageTarget | undefined {
  return targets.find(
    (t) => t.type === "page" && t.webSocketDebuggerUrl && !/^(devtools|chrome-extension|chrome|edge|moz-extension):/.test(t.url),
  ) ?? targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl && !/^(devtools|chrome-extension):/.test(t.url));
}

/**
 * Runs one command in the browser's current tab. Chrome-family browsers speak the Chrome DevTools Protocol on the
 * debugging port, and Firefox speaks WebDriver BiDi, so the two are different calls.
 */
async function runInTab(
  family: "chromium" | "gecko",
  debugPort: number,
  action: { kind: "navigate"; url: string } | { kind: "eval"; expression: string },
): Promise<unknown> {
  if (family === "gecko") {
    const bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${debugPort}/session`);
    try {
      await bidi.newSession();
      const tree = (await bidi.send("browsingContext.getTree", {})) as { contexts?: Array<{ context?: string }> } | undefined;
      const id = tree?.contexts?.[0]?.context;
      if (!id) throw new Error("Firefox has no open tab to use.");
      if (action.kind === "navigate") {
        await bidi.send("browsingContext.navigate", { context: id, url: action.url, wait: "interactive" });
        return { navigated: true, url: action.url };
      }
      return await bidi.send("script.evaluate", { expression: action.expression, target: { context: id }, awaitPromise: true });
    } finally {
      bidi.close();
    }
  }
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  const target = pickPageTarget((await res.json()) as PageTarget[]);
  if (!target?.webSocketDebuggerUrl) {
    if (action.kind === "navigate") {
      // No ordinary tab is open, so open one.
      const version = (await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()) as { webSocketDebuggerUrl?: string };
      if (!version.webSocketDebuggerUrl) throw new Error("The browser did not give a debugging address.");
      const browserClient = await WebDriverBiDiClient.connect(version.webSocketDebuggerUrl, 3000);
      try {
        await browserClient.send("Target.createTarget", { url: action.url });
      } finally {
        browserClient.close();
      }
      return { navigated: true, url: action.url };
    }
    throw new Error("The browser has no open web page to run this in. Open a page first.");
  }
  const client = await WebDriverBiDiClient.connect(target.webSocketDebuggerUrl, 3000);
  try {
    if (action.kind === "navigate") {
      const nav = (await client.send("Page.navigate", { url: action.url })) as { errorText?: string } | undefined;
      if (nav?.errorText) throw new Error(`The browser could not open ${action.url}: ${nav.errorText}`);
      return { navigated: true, url: action.url };
    }
    const out = (await client.send("Runtime.evaluate", {
      expression: action.expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text ?? "The script threw an error.");
    return { result: out.result?.value ?? out.result?.description };
  } finally {
    client.close();
  }
}

export const navigateBrowserTab = (family: "chromium" | "gecko", debugPort: number, url: string) =>
  runInTab(family, debugPort, { kind: "navigate", url });
export const evalInBrowserTab = (family: "chromium" | "gecko", debugPort: number, expression: string) =>
  runInTab(family, debugPort, { kind: "eval", expression });

/**
 * The ID in an add-on's moz-extension:// address. Firefox hands it out only to a browser started with system access
 * (`MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`, see launchExtensionBrowser); without it the answer has no `policy` and this is undefined.
 */
async function firefoxExtensionUuid(client: WebDriverBiDiClient, extensionId: string | undefined): Promise<string | undefined> {
  try {
    const res = await client.send<{ extensions?: Array<{ id?: string; policy?: { uuid?: string } | null }> }>(
      "webExtension.moz:listExtensions",
      {},
    );
    return res.extensions?.find((e) => e.id === extensionId)?.policy?.uuid;
  } catch {
    return undefined;
  }
}

export async function installFirefoxViaBiDi(
  debugPort: number,
  extensionPath: string,
  timeoutMs = FIREFOX_INSTALL_WAIT_MS,
  /** Returns false once the browser has exited, so there is no point waiting for it. */
  isAlive: () => boolean = () => true,
): Promise<{ id?: string | undefined; /** The ID in the add-on's moz-extension:// address. */ uuid?: string | undefined; loaded: boolean }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isAlive()) {
    try {
      const client = await WebDriverBiDiClient.connect(
        `ws://127.0.0.1:${debugPort}/session`,
        400,
      );
      try {
        await client.send("session.new", { capabilities: {} }).catch(() => {});
        const res = await client.installExtension({ type: "path", value: extensionPath });
        return { id: res.extension, uuid: await firefoxExtensionUuid(client, res.extension), loaded: true };
      } finally {
        client.close();
      }
    } catch { /* ignore */ }
    await Bun.sleep(150);
  }
  return { loaded: false };
}

/** True for Google Chrome (or branded Edge): the builds that ignore `--load-extension` since 137. Chromium and Chrome for Testing are not. */
export function isBrandedChromePath(exe: string): boolean {
  const lower = exe.toLowerCase();
  return !lower.includes("chromium") && !lower.includes("testing");
}

/** The "branded Chrome ignores --load-extension" note is printed once per run, however many browsers a command starts. */
let brandedChromeNoteShown = false;

/**
 * Firefox only opens an add-on's pages (popup, options) for a remote client, and only says what their address is, when it
 * is started with system access. It is on for every Firefox that extkit starts: the debugging port is on 127.0.0.1 and the
 * browser has its own throwaway profile. See docs/THREAT_MODEL.md.
 */
function firefoxEnv(browser: BrowserTarget, headless?: boolean, display?: string): NodeJS.ProcessEnv {
  const base = display ? { ...process.env, DISPLAY: display } : process.env;
  if (browser !== "firefox") return base;
  return { ...base, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", ...(headless ? { MOZ_HEADLESS: "1" } : {}) };
}

/**
 * Ladybird takes the extension on its command line (`--load-extension`, one folder per flag) and a self-contained
 * profile with `--profile-path`. It has no debugging port that extkit uses yet, so there is no reload over DevTools,
 * no page evaluation and no `smoke`: the dev client inside the extension does the reloading, as for Firefox.
 */
async function launchLadybird(
  exe: string,
  rootDir: string,
  outDir: string,
  options: { profileDir?: string; webExt?: WebExtConfig | undefined; companionExtensions?: string[] | undefined } | undefined,
): Promise<{ pid: number; kill: () => void; profileDir: string }> {
  const webExt = options?.webExt;
  const profileDir = resolve(options?.profileDir ?? join(rootDir, ".extkit", "profile-ladybird"));
  await mkdir(profileDir, { recursive: true });
  const companionDirs = (options?.companionExtensions ?? [])
    .map((p) => (p.startsWith("/") || /^[A-Za-z]:/.test(p) ? p : join(rootDir, p)))
    .filter((p) => existsSync(p));
  const args = [
    "--profile-path",
    profileDir,
    ...[outDir, ...companionDirs].flatMap((dir) => ["--load-extension", dir]),
    "--new-window",
    ...(webExt?.startUrls ?? []),
  ];
  if (process.env.EXTKIT_DEBUG) await mkdir(join(rootDir, ".extkit"), { recursive: true });
  const browserLog = process.env.EXTKIT_DEBUG ? Bun.file(join(rootDir, ".extkit", "browser.log")) : undefined;
  const proc = Bun.spawn([exe, ...args], { stdout: browserLog ?? "ignore", stderr: browserLog ?? "ignore" });
  return { pid: proc.pid, profileDir, kill: () => proc.kill() };
}

export async function launchExtensionBrowser(
  rootDir: string,
  outDir: string,
  browser: BrowserTarget = "chrome",
  devReloadPort?: number,
  options?: { /** The size of the first window, in pixels. */ windowSize?: { width: number; height: number } | undefined; profileDir?: string; webExt?: WebExtConfig | undefined; companionExtensions?: string[] | undefined; binary?: string | undefined; /** No window: for runs nobody watches (smoke, loop). */ headless?: boolean; /** The X display the browser opens its window on (`:123`), instead of the one it inherits. */ display?: string; /** Keep the end of what the browser writes to its error output, to say why it did not start. */ captureOutput?: boolean },
): Promise<{ pid: number; kill: () => void; /** The end of the browser's error output (with `captureOutput`). */ output?: () => string; extensionId?: string | undefined; /** Firefox only: the ID in the add-on's moz-extension:// address. */ extensionUuid?: string | undefined; debugPort?: number; profileDir?: string } | undefined> {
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
    const pushExit = await Bun.spawn([adb, "push", outDir, "/data/local/tmp/extkit-extension"], {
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
  const resolved = resolveBrowserBinary(browser, { flag: options?.binary, webExt, rootDir });
  if (!resolved) return undefined;
  const exe = resolved.path;
  if ((browser === "edge" || browser === "opera") && resolved.source === "managed") {
    console.warn(`[extkit dev] No ${browser === "edge" ? "Microsoft Edge" : "Opera"} found; opening the Chromium that \`extkit install-browser\` fetched instead. Pass --chromium-binary <path> to use the real one.`);
  }

  if (browser === "ladybird") return launchLadybird(exe, rootDir, outDir, options);

  const explicitProfile =
    browser === "firefox" ? webExt?.firefoxProfile : webExt?.chromiumProfile;
  const profileDir =
    options?.profileDir ??
    explicitProfile ??
    join(rootDir, ".extkit", `profile-${browser}`);
  const reusedProfile = existsSync(join(profileDir, "Default"));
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
  // A file from an earlier run of this profile would name a port that is not this browser's.
  if (browser === "firefox") await Bun.file(join(profileDir, "WebDriverBiDiServer.json")).delete().catch(() => {});
  let debugPort = 0;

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
          "0",
          ...(options?.windowSize ? ["--width", String(options.windowSize.width), "--height", String(options.windowSize.height)] : []),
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
          ...chromiumKeychainArgs(process.platform),
          ...(webExt?.openDevtools ? ["--auto-open-devtools-for-tabs"] : []),
          ...(options?.headless ? ["--headless=new"] : []),
          ...(options?.windowSize ? [`--window-size=${options.windowSize.width},${options.windowSize.height}`] : []),
          ...(webExt?.chromiumArgs ?? []),
          ...(webExt?.startUrls ?? []),
        ];

  // The browser's own output is discarded. With EXTKIT_DEBUG=1 it goes to .extkit/browser.log, to see why one will not start.
  if (process.env.EXTKIT_DEBUG) await mkdir(join(rootDir, ".extkit"), { recursive: true });
  const browserLog = process.env.EXTKIT_DEBUG ? Bun.file(join(rootDir, ".extkit", "browser.log")) : undefined;
  const capture = options?.captureOutput === true && !browserLog;
  const proc = Bun.spawn([exe, ...args], { stdout: browserLog ?? "ignore", stderr: capture ? "pipe" : browserLog ?? "ignore", env: firefoxEnv(browser, options?.headless, options?.display) });
  const untrack = trackBrowser(proc.pid, profileDir);
  void proc.exited.then(untrack);
  let errorTail = "";
  if (capture && proc.stderr instanceof ReadableStream) {
    const decoder = new TextDecoder();
    void (async () => {
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) errorTail = (errorTail + decoder.decode(chunk, { stream: true })).slice(-4000);
    })().catch(() => {});
  }
  let extensionId: string | undefined;
  let extensionUuid: string | undefined;

  if (browser === "firefox") debugPort = await readFirefoxBidiPort(profileDir, () => proc.exitCode === null, 60_000, () => errorTail);
  else {
    // A browser starting cold (Edge on a CI runner took more than 3s) writes this file late. Stop waiting if it quit.
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && proc.exitCode === null) {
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
      const res = await installFirefoxViaBiDi(debugPort, outDir, FIREFOX_INSTALL_WAIT_MS, () => proc.exitCode === null);
      extensionId = res.id;
      extensionUuid = res.uuid;
      if (!res.loaded && proc.exitCode !== null) {
        console.warn(describeBrowserExit(exe, proc.exitCode));
      } else if (!res.loaded) {
        console.warn(
          `[extkit dev] Firefox did not accept the extension within ${FIREFOX_INSTALL_WAIT_MS / 1000}s, so it is not loaded. Open about:debugging in Firefox and load ${join(outDir, "manifest.json")} as a temporary add-on, or run again with EXTKIT_DEBUG=1 and read .extkit/browser.log.`,
        );
      }
    } else if (browserFamily(browser) === "chromium") {
      // A browser that has only just started (a cold Edge on a CI runner) can take a while to answer on its DevTools port.
      // Not at all when the browser has quit or never wrote its port (port 0 is nothing to connect to): that used to cost the full 10 s.
      const res =
        debugPort > 0 && proc.exitCode === null
          ? await loadUnpackedViaCdp(debugPort, outDir, 10_000, () => proc.exitCode === null)
          : { loaded: false, error: proc.exitCode !== null ? describeBrowserExit(exe, proc.exitCode) : "the browser did not report a DevTools port" };
      if (!res.loaded && proc.exitCode !== null) console.warn(describeBrowserExit(exe, proc.exitCode));
      extensionId = res.id;
      if (!res.loaded && process.env.EXTKIT_DEBUG) console.warn(`[extkit] ${browser} did not take the extension: ${res.error ?? "unknown reason"}`);
      // A profile from an earlier session starts the extension's old service worker script (see refreshUnpackedExtension).
      if (reusedProfile && res.loaded) void refreshUnpackedExtension(debugPort, outDir);
      if (!res.loaded && isBrandedChromePath(exe) && !brandedChromeNoteShown) {
        brandedChromeNoteShown = true;
        console.warn(
          `[extkit] Chrome did not accept the extension over its debugging port. Branded Chrome/Edge 137+ ignores --load-extension, so load ${outDir} from chrome://extensions, or run "extkit install-browser chrome" to use Chrome for Testing.${res.error ? ` (The browser said: ${res.error})` : ""}`,
        );
      }
    }
  } catch {
    // Non-fatal: browser remains open even if remote debugging handshake fails
  }

  return {
    pid: proc.pid,
    extensionId,
    ...(extensionUuid ? { extensionUuid } : {}),
    debugPort,
    profileDir,
    ...(capture ? { output: () => errorTail } : {}),
    kill: () => {
      untrack();
      proc.kill();
      // A browser that does not quit on the first signal (it is busy, or hung) is stopped for good, with its helpers: they are what a run used to leave behind.
      const stop = setTimeout(() => {
        if (proc.exitCode === null) killBrowserNow({ pid: proc.pid, profileDir });
      }, 2000);
      stop.unref?.();
      void proc.exited.then(() => {
        clearTimeout(stop);
        // The parent is gone: helpers that outlived it are stopped too.
        sweepProfile(profileDir);
      });
    },
  };
}

/**
 * Builds an extension and launches a browser instance with it loaded (for E2E scripts / `extkit start`).
 */
export async function runExtension(
  rootDir = process.cwd(),
  options: { browser?: BrowserTarget | undefined; manifestVersion?: 2 | 3 | undefined } = {},
) {
  const { buildExtension } = await import("../build");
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

/**
 * Chrome encrypts cookies and saved passwords with a key it keeps in the system keychain. On macOS, a Chrome for Testing
 * started with a new profile asks for the keychain password ("Chrome for Testing Safe Storage"), once per helper process,
 * so several dialogs can stack up. The profile extkit starts is a throwaway test profile, so use a stand-in key store and
 * never ask.
 */
export function chromiumKeychainArgs(platform: string): string[] {
  if (platform === "darwin") return ["--use-mock-keychain"];
  if (platform === "linux") return ["--password-store=basic"];
  return [];
}
