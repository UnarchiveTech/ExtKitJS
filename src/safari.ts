// Safari helper: build the extension for Safari, start `safaridriver`, install the extension in an automation window, and, for the step
// only a person can do (letting the extension work on a website), print what to click and wait until it has been done.
//
// Safari 26 and later install an unpacked folder through WebDriver (`POST /session/{id}/webextension`), with no Xcode project and no
// signing. What it cannot do alone is the extension's access to a website: Safari asks for it in its own window, and a test cannot
// answer. Safari also gives the extension a new random id each session, so an answer given once does not carry over. This helper
// therefore says what to do, in the terminal, and checks that it has been done.
//
// Like `extkitjs/playwright`, this file runs on Node and on Bun (it is its own entry point, `extkitjs/safari`), so it uses no Bun API
// and builds by running the extkit CLI. Keep it that way: do not import build code here.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { createSafariPage, type SafariPage, type SafariRequest } from "./safari-page";
import { buildForBrowser } from "./util/chrome-launch";

export type { SafariPage } from "./safari-page";

export interface SafariExtensionOptions {
  /**
   * Install this folder as it is, and build nothing: the unpacked Safari build you ship (for example `dist/safari-mv3`), so the test runs what the users get. It must
   * hold a `manifest.json`. Default: the project is built for Safari first.
   */
  outDir?: string | undefined;
  /** Project folder. Default: `EXTKIT_ROOT_DIR` or the current folder. */
  rootDir?: string | undefined;
  /** Use Safari Technology Preview's driver. Default: false. */
  technologyPreview?: boolean | undefined;
  /** The `safaridriver` to run. Default: the one in macOS (or in Safari Technology Preview). */
  safaridriverPath?: string | undefined;
  /**
   * A person is at the machine and can do what `waitForAccess` asks. Default: true when the process has a terminal.
   * Without one, `waitForAccess` stops with the instructions as the error, so a run on a machine nobody watches fails clearly.
   */
  attended?: boolean | undefined;
  /** Where instructions go. Default: `console.log`. */
  say?: ((text: string) => void) | undefined;
  /** The command that runs extkit, before its arguments. Default: this package's launcher, run by the current runtime. */
  extkitCommand?: string[] | undefined;
}

export interface WaitForAccessOptions {
  /** A page the extension's content script matches. It is opened in Safari. */
  url: string;
  /** JavaScript for the page that is true once the content script has run, for example `document.documentElement.dataset.ready === "1"`. */
  ready: string;
  /** How long to wait for the person, in milliseconds. Default: 180000 (3 minutes). */
  timeoutMs?: number;
  /** Replaces the printed instructions. */
  instructions?: string;
  /** How often the page is looked at, in milliseconds. Default: 1000. */
  pollMs?: number;
}

export interface SafariExtension {
  /** What `safaridriver` returned for the install. It is not the extension's address; Safari's own address for it is random. */
  extensionId: string;
  /** The folder that was built and installed. */
  outDir: string;
  /** The driver's address, for a WebDriver client of your own: `http://127.0.0.1:<port>`, and the session id. */
  driverUrl: string;
  sessionId: string;
  /** Sends a WebDriver command of the session (`webdriver("GET", "/window/handles")`) and gives its `value`. */
  webdriver: SafariRequest;
  /** Opens an address in the automation window and waits for it to load. */
  navigate(url: string): Promise<void>;
  /** Runs JavaScript in the page and returns its value. The script is a function body: `return document.title`. */
  execute<T = unknown>(script: string, args?: unknown[]): Promise<T>;
  /** The page's title and address. */
  title(): Promise<string>;
  url(): Promise<string>;
  /** A PNG of the page, as base64. */
  screenshot(): Promise<string>;
  /**
   * The page of the automation window, with the actions of a page from `launchTestExtension` in Chrome and Firefox: `click`, `fill`, `press`, `text`, `expect(...)`, the real `mouse`
   * and `keyboard`, `goto`, `reload`, `evaluate`, `screenshot`. Not here: request routes, page events, a fake clock (Safari offers no protocol for them).
   */
  page: SafariPage;
  /**
   * Opens `url` and waits until `ready` is true. When it is not (the extension has no access to the site yet), the instructions for the
   * person at the machine are printed once and the page is looked at again every second until the person has done it, or the timeout.
   * Resolves with how long it took, in milliseconds (0 when the extension already had access).
   */
  waitForAccess(options: WaitForAccessOptions): Promise<number>;
  /** Ends the session and stops the driver. */
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

/** What to do in Safari when the extension is installed but has no access to the site. */
export function accessInstructions(url: string): string {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  return [
    "",
    "extkit: the extension is installed in Safari, but it is not working on this site yet. Safari wants the person at the Mac to allow it.",
    "  In the window that this test opened, the toolbar button with the puzzle piece and a warning sign is Safari's automation menu",
    "  (Continue, Stop, Turn Off Automation), not the list of extensions, so the permission cannot be given from it.",
    "  What to try, in the menu bar at the top of the screen (not in that window):",
    "    1. Develop > Allow Unsigned Extensions (Safari turns this off again each time it starts).",
    "    2. Safari > Settings > Extensions: turn the extension on.",
    `    3. Allow it on ${host} (or on every website) there.`,
    "  Whether Safari lets an automation session's extension be switched on this way has not been confirmed. This test carries on by itself",
    "  once the page shows the extension working, and Safari gives the extension a new identity in every session.",
    "",
  ].join("\n");
}

class WebDriverHttp {
  constructor(private readonly base: string) {}

  async request<T = unknown>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: { value?: T & { error?: string; message?: string } } = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!res.ok || (json.value && typeof json.value === "object" && "error" in json.value && (json.value as { error?: string }).error)) {
      const v = json.value as { error?: string; message?: string } | undefined;
      throw new Error(`safaridriver ${method} ${path}: ${v?.error ?? res.status}${v?.message ? ` (${v.message})` : ""}`);
    }
    return json.value as T;
  }
}

/**
 * Builds the project for Safari, starts safaridriver and a Safari automation window, and installs the extension.
 *
 * ```ts
 * import { launchSafariExtension } from "extkitjs/safari";
 * const safari = await launchSafariExtension();
 * await safari.waitForAccess({ url: "http://127.0.0.1:4000/", ready: "document.documentElement.dataset.cs === 'ran'" });
 * expect(await safari.execute("return document.title")).toBe("My page");
 * await safari.close();
 * ```
 *
 * Needs Safari 26 or later with remote automation allowed (`safaridriver --enable`, once; Safari > Develop > Developer Settings >
 * Allow Remote Automation).
 */
export async function launchSafariExtension(options: SafariExtensionOptions = {}): Promise<SafariExtension> {
  const outDir = options.outDir
    ? resolve(options.outDir)
    : await buildForBrowser(
        "safari",
        options.rootDir ?? process.env.EXTKIT_ROOT_DIR ?? process.cwd(),
        options.extkitCommand ?? [process.execPath, fileURLToPath(new URL("../bin/extkit.mjs", import.meta.url))],
      );
  if (options.outDir && !existsSync(join(outDir, "manifest.json"))) throw new Error(`[extkit test] ${outDir} has no manifest.json: \`outDir\` is the unpacked extension folder to install (for example dist/safari-mv3).`);
  const driverPath =
    options.safaridriverPath ??
    (options.technologyPreview ? "/Applications/Safari Technology Preview.app/Contents/MacOS/safaridriver" : "/usr/bin/safaridriver");
  const port = await freePort();
  const driver: ChildProcess = spawn(driverPath, ["-p", String(port)], { stdio: "ignore" });
  const driverUrl = `http://127.0.0.1:${port}`;
  const http = new WebDriverHttp(driverUrl);
  let sessionId: string | undefined;
  let quitSafari = () => {};
  const stopDriver = () => {
    if (driver.exitCode === null) driver.kill();
    quitSafari();
  };
  try {
    driver.once("error", () => undefined);
    for (let i = 0; ; i++) {
      if (driver.exitCode !== null) throw new Error(`safaridriver (${driverPath}) exited with code ${driver.exitCode}. Is it installed, and is remote automation allowed? Run "safaridriver --enable" once.`);
      try {
        await http.request("GET", "/status", undefined, 1000);
        break;
      } catch (err) {
        if (i >= 50) throw new Error(`safaridriver (${driverPath}) did not start: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
        await sleep(100);
      }
    }
    const created = await http.request<{ sessionId: string; capabilities?: Record<string, unknown> }>("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } }, 60_000);
    sessionId = created.sessionId;
    // Ending the session and stopping the driver leave the Safari window of the session open. Its process id is in the capabilities.
    const safariPid = typeof created.capabilities?.["safari:processID"] === "number" ? (created.capabilities["safari:processID"] as number) : undefined;
    quitSafari = () => {
      if (safariPid === undefined) return;
      try {
        process.kill(safariPid);
      } catch {
        /* it has already quit */
      }
    };
    const id = sessionId;
    const installed = await http.request<{ extension: string }>("POST", `/session/${id}/webextension`, { type: "path", path: outDir });
    const attended = options.attended ?? Boolean(process.stdin.isTTY);
    const say = options.say ?? ((text: string) => console.log(text));

    const execute = async <T>(script: string, args: unknown[] = []): Promise<T> => http.request<T>("POST", `/session/${id}/execute/sync`, { script, args });
    const handle: SafariExtension = {
      extensionId: installed.extension,
      outDir,
      driverUrl,
      sessionId: id,
      navigate: async (url) => void (await http.request("POST", `/session/${id}/url`, { url })),
      execute,
      webdriver: (method, path, body, timeoutMs) => http.request(method, `/session/${id}${path}`, body, timeoutMs),
      page: createSafariPage((method, path, body, timeoutMs) => http.request(method, `/session/${id}${path}`, body, timeoutMs)),
      title: () => http.request<string>("GET", `/session/${id}/title`),
      url: () => http.request<string>("GET", `/session/${id}/url`),
      screenshot: () => http.request<string>("GET", `/session/${id}/screenshot`),
      waitForAccess: async ({ url, ready, timeoutMs = 180_000, instructions, pollMs = 1000 }) => {
        const started = Date.now();
        const isReady = async () => Boolean(await execute<unknown>(`return Boolean((function () { return ${ready}; })())`).catch(() => false));
        await handle.navigate(url);
        // The content script runs a moment after the page does.
        for (let i = 0; i < 6; i++) {
          if (await isReady()) return 0;
          await sleep(250);
        }
        const text = instructions ?? accessInstructions(url);
        if (!attended) throw new Error(`The extension has no access to ${url} and nobody is at the machine to allow it.\n${text}`);
        say(text);
        for (let polls = 1; Date.now() - started < timeoutMs; polls++) {
          await sleep(pollMs);
          if (await isReady()) {
            say("extkit: the extension is working on the page. Carrying on.\n");
            return Date.now() - started;
          }
          // A permission given after the page loaded only applies to the next load, so the page is loaded again now and then.
          if (polls % 5 === 0) await handle.navigate(url).catch(() => undefined);
        }
        throw new Error(`The extension still had no access to ${url} after ${Math.round(timeoutMs / 1000)} seconds.\n${text}`);
      },
      close: async () => {
        await http.request("DELETE", `/session/${id}`).catch(() => undefined);
        stopDriver();
      },
    };
    return handle;
  } catch (err) {
    if (sessionId) await http.request("DELETE", `/session/${sessionId}`).catch(() => undefined);
    stopDriver();
    throw err;
  }
}
