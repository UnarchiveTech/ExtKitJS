import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WebDriverBiDiClient } from "../browsers/bidi";
import { launchExtensionBrowser } from "../browsers/browser";
import { buildExtension } from "../build";
import type { BrowserTarget } from "../types";

export type ExtensionPageShorthand =
  | "popup"
  | "options"
  | "sidepanel"
  | "newtab"
  | "devtools"
  | "sandbox";

const PAGE_SHORTHANDS = new Set<string>([
  "popup",
  "options",
  "sidepanel",
  "newtab",
  "devtools",
  "sandbox",
]);

export interface LaunchTestExtensionOptions {
  rootDir?: string;
  browser?: BrowserTarget | undefined;
  manifestVersion?: 2 | 3 | undefined;
}

export interface TestExtensionPage {
  url: string;
  evaluate: <T = unknown>(
    fnOrExpr: string | ((...args: never[]) => T),
    ...args: unknown[]
  ) => Promise<T>;
  waitForContentScript: (selectorOrMarker?: string, timeoutMs?: number) => Promise<boolean>;
  close: () => Promise<void>;
}

export interface TestExtensionHandle {
  browser: BrowserTarget;
  outDir: string;
  extensionId?: string | undefined;
  debugPort?: number;
  browserPid?: number | undefined;
  openPage: (urlOrPage: string | ExtensionPageShorthand) => Promise<TestExtensionPage>;
  waitForContentScript: (
    page: TestExtensionPage,
    selectorOrMarker?: string,
    timeoutMs?: number,
  ) => Promise<boolean>;
  serviceWorker: {
    evaluate: <T = unknown>(
      fnOrExpr: string | ((...args: never[]) => T),
      ...args: unknown[]
    ) => Promise<T>;
  };
  close: () => Promise<void>;
}

export function resolveExtensionPageUrl(
  urlOrPage: string | ExtensionPageShorthand,
  browser: BrowserTarget,
  extensionId?: string | undefined,
  profileDir?: string,
  outDir?: string,
  /** Firefox: the ID in the add-on's address, from launchExtensionBrowser. */
  extensionUuid?: string,
): string {
  if (!PAGE_SHORTHANDS.has(urlOrPage)) return urlOrPage;
  let pagePath = `${urlOrPage}.html`;
  if (outDir) {
    const manifestPath = join(outDir, "manifest.json");
    if (existsSync(manifestPath)) {
      try {
        const mf = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          action?: { default_popup?: string };
          browser_action?: { default_popup?: string };
          options_ui?: { page?: string };
          options_page?: string;
          side_panel?: { default_path?: string };
          sidebar_action?: { default_panel?: string };
          chrome_url_overrides?: { newtab?: string };
          devtools_page?: string;
        };
        const mapped =
          urlOrPage === "popup"
            ? mf.action?.default_popup ?? mf.browser_action?.default_popup
            : urlOrPage === "options"
              ? mf.options_ui?.page ?? mf.options_page
              : urlOrPage === "sidepanel"
                ? mf.side_panel?.default_path ?? mf.sidebar_action?.default_panel
                : urlOrPage === "newtab"
                  ? mf.chrome_url_overrides?.newtab
                  : urlOrPage === "devtools"
                    ? mf.devtools_page
                    : undefined;
        if (typeof mapped === "string" && mapped.trim()) {
          pagePath = mapped.replace(/^\/+/, "");
        }
      } catch { /* ignore */ }
    }
  }
  if (browser === "firefox") {
    if (extensionUuid) return `moz-extension://${extensionUuid}/${pagePath}`;
    if (profileDir && extensionId) {
      const prefsPath = join(profileDir, "prefs.js");
      if (existsSync(prefsPath)) {
        const prefsText = readFileSync(prefsPath, "utf8");
        const match = prefsText.match(
          /user_pref\("extensions\.webextensions\.uuids",\s*"((?:[^"\\]|\\.)*)"\)/,
        );
        if (match?.[1]) {
          try {
            const uuids = JSON.parse(match[1].replaceAll('\\"', '"')) as Record<string, string>;
            const uuid = uuids[extensionId];
            if (uuid) return `moz-extension://${uuid}/${pagePath}`;
          } catch { /* ignore */ }
        }
      }
    }
    throw new Error(
      `[extkit test] Could not resolve Firefox internal UUID for "${urlOrPage}" (extensionId=${extensionId ?? "unknown"}).`,
    );
  }
  if (!extensionId) {
    throw new Error(
      `[extkit test] Cannot open "${urlOrPage}" shorthand without an extensionId from CDP Extensions.loadUnpacked.`,
    );
  }
  return `chrome-extension://${extensionId}/${pagePath}`;
}

function serializeEvalExpression(
  fnOrExpr: string | ((...args: never[]) => unknown),
  args: unknown[],
): string {
  if (typeof fnOrExpr === "function") {
    return `(${fnOrExpr.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`;
  }
  return fnOrExpr;
}

async function cdpEvaluate<T>(
  wsUrl: string,
  fnOrExpr: string | ((...args: never[]) => T),
  args: unknown[],
): Promise<T> {
  const client = await WebDriverBiDiClient.connect(wsUrl, 5000);
  try {
    const res = await client.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string | undefined } };
    }>("Runtime.evaluate", {
      expression: serializeEvalExpression(fnOrExpr, args),
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          "CDP Runtime.evaluate failed",
      );
    }
    return res.result?.value as T;
  } finally {
    client.close();
  }
}

async function fetchCdpTargets(debugPort: number) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  if (!res.ok) return [];
  return (await res.json()) as Array<{
    id: string;
    type: string;
    url: string;
    webSocketDebuggerUrl?: string;
  }>;
}

/**
 * Builds an extension, launches a real browser with CDP/BiDi enabled, and returns
 * page + service-worker evaluation helpers for E2E tests (`extkit test --browser`).
 */
export async function launchTestExtension(
  options: LaunchTestExtensionOptions = {},
): Promise<TestExtensionHandle> {
  const rootDir = options.rootDir ?? process.env.EXTKIT_ROOT_DIR ?? process.cwd();
  const envBrowser = process.env.EXTKIT_TEST_BROWSER as BrowserTarget | undefined;
  const targetBrowser = options.browser ?? envBrowser ?? "chrome";
  if (targetBrowser === "ladybird") throw new Error(`[extkit test] Ladybird can be started with "extkit dev --open -b ladybird", but extkit cannot drive it yet, so this command does not support it.`);

  const build = await buildExtension(rootDir, {
    browser: targetBrowser,
    manifestVersion: options.manifestVersion,
  });

  const launched = await launchExtensionBrowser(rootDir, build.outDir, build.browser);
  if (!launched || !launched.debugPort) {
    launched?.kill();
    throw new Error(
      `[extkit test] Could not launch ${build.browser} with remote debugging (executable missing or unsupported target).`,
    );
  }

  const debugPort = launched.debugPort;
  const openCleanups: Array<() => Promise<void> | void> = [];

  const waitForContentScript = async (
    page: TestExtensionPage,
    selectorOrMarker?: string,
    timeoutMs = 5000,
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await page
        .evaluate((marker?: string) => {
          if (marker) {
            return Boolean(
              document.querySelector(marker) || (globalThis as Record<string, unknown>)[marker],
            );
          }
          const hosts = (globalThis as Record<string, unknown>).__extkitShadowHosts as
            | { size?: number }
            | undefined;
          return Boolean(
            (hosts && typeof hosts.size === "number" && hosts.size > 0) ||
              document.documentElement?.dataset?.extkitLoaded,
          );
        }, selectorOrMarker)
        .catch(() => false);
      if (ok) return true;
      await Bun.sleep(100);
    }
    throw new Error(
      `[extkit test] Timed out after ${timeoutMs}ms waiting for content script${selectorOrMarker ? ` (${selectorOrMarker})` : ""}.`,
    );
  };

  if (build.browser === "firefox") {
    const bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${debugPort}/session`, 5000);
    await bidi.send("session.new", { capabilities: {} }).catch(() => {});
    openCleanups.push(() => bidi.close());

    const openPage = async (urlOrPage: string | ExtensionPageShorthand): Promise<TestExtensionPage> => {
      const url = resolveExtensionPageUrl(
        urlOrPage,
        build.browser,
        launched.extensionId,
        launched.profileDir,
        build.outDir,
        launched.extensionUuid,
      );
      const created = await bidi.send<{ context: string }>("browsingContext.create", {
        type: "tab",
      });
      const context = created.context;
      await bidi.send("browsingContext.navigate", { context, url, wait: "complete" });
      const evaluate = async <T = unknown>(
        fnOrExpr: string | ((...args: never[]) => T),
        ...args: unknown[]
      ): Promise<T> => {
        const res = await bidi.send<{
          type: string;
          result?: { value?: unknown };
          exceptionDetails?: { text?: string };
        }>("script.evaluate", {
          expression: serializeEvalExpression(fnOrExpr, args),
          target: { context },
          awaitPromise: true,
        });
        if (res.exceptionDetails) {
          throw new Error(res.exceptionDetails.text ?? "BiDi script.evaluate failed");
        }
        return res.result?.value as T;
      };
      const page: TestExtensionPage = {
        url,
        evaluate,
        waitForContentScript: (marker, timeoutMs) => waitForContentScript(page, marker, timeoutMs),
        close: async () => {
          await bidi.send("browsingContext.close", { context }).catch(() => {});
        },
      };
      return page;
    };

    return {
      browser: build.browser,
      outDir: build.outDir,
      extensionId: launched.extensionId,
      debugPort,
      browserPid: launched.pid,
      openPage,
      waitForContentScript,
      serviceWorker: {
        evaluate: async <T = unknown>(
          fnOrExpr: string | ((...args: never[]) => T),
          ...args: unknown[]
        ): Promise<T> => {
          const realmsRes = await bidi
            .send<{ realms?: Array<{ realm: string; origin?: string; type?: string }> }>(
              "script.getRealms",
              {},
            )
            .catch(() => ({ realms: [] }));
          const bgRealm = realmsRes.realms?.find(
            (r) =>
              r.origin?.startsWith("moz-extension://") &&
              (r.type === "service-worker" || r.type === "worker" || r.type === "window"),
          );
          if (!bgRealm) {
            throw new Error(
              "[extkit test] No Firefox extension background realm exposed via WebDriver BiDi script.getRealms.",
            );
          }
          const res = await bidi.send<{
            result?: { value?: unknown };
            exceptionDetails?: { text?: string };
          }>("script.evaluate", {
            expression: serializeEvalExpression(fnOrExpr, args),
            target: { realm: bgRealm.realm },
            awaitPromise: true,
          });
          if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text ?? "BiDi background script.evaluate failed");
          }
          return res.result?.value as T;
        },
      },
      close: async () => {
        for (const fn of openCleanups) await fn();
        launched.kill();
      },
    };
  }

  const versionRes = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
  const versionMeta = (await versionRes.json()) as { webSocketDebuggerUrl?: string };
  if (!versionMeta.webSocketDebuggerUrl) {
    launched.kill();
    throw new Error(`[extkit test] Missing CDP browser WebSocket URL on port ${debugPort}.`);
  }
  const browserClient = await WebDriverBiDiClient.connect(versionMeta.webSocketDebuggerUrl, 5000);
  openCleanups.push(() => browserClient.close());

  const openPage = async (urlOrPage: string | ExtensionPageShorthand): Promise<TestExtensionPage> => {
    const url = resolveExtensionPageUrl(
      urlOrPage,
      build.browser,
      launched.extensionId,
      launched.profileDir,
      build.outDir,
      launched.extensionUuid,
    );
    const { targetId } = await browserClient.send<{ targetId: string }>("Target.createTarget", {
      url,
    });
    let pageWsUrl: string | undefined;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const targets = await fetchCdpTargets(debugPort);
      const match = targets.find((t) => t.id === targetId && t.webSocketDebuggerUrl);
      if (match?.webSocketDebuggerUrl) {
        pageWsUrl = match.webSocketDebuggerUrl;
        break;
      }
      await Bun.sleep(50);
    }
    if (!pageWsUrl) {
      throw new Error(`[extkit test] Could not attach to page target ${targetId}.`);
    }

    const page: TestExtensionPage = {
      url,
      evaluate: (fnOrExpr, ...args) => cdpEvaluate(pageWsUrl!, fnOrExpr, args),
      waitForContentScript: (marker, timeoutMs) => waitForContentScript(page, marker, timeoutMs),
      close: async () => {
        await browserClient.send("Target.closeTarget", { targetId }).catch(() => {});
      },
    };

    const loadDeadline = Date.now() + 5000;
    while (Date.now() < loadDeadline) {
      const ready = await page
        .evaluate(() => document.readyState === "complete" || document.readyState === "interactive")
        .catch(() => false);
      if (ready) break;
      await Bun.sleep(50);
    }

    return page;
  };

  const serviceWorker = {
    evaluate: async <T = unknown>(
      fnOrExpr: string | ((...args: never[]) => T),
      ...args: unknown[]
    ): Promise<T> => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const targets = await fetchCdpTargets(debugPort);
        const sw = targets.find(
          (t) =>
            (t.type === "service_worker" || t.type === "background_page") &&
            t.webSocketDebuggerUrl &&
            (!launched.extensionId || t.url.includes(launched.extensionId)),
        );
        if (sw?.webSocketDebuggerUrl) {
          return cdpEvaluate(sw.webSocketDebuggerUrl, fnOrExpr, args);
        }
        await Bun.sleep(100);
      }
      throw new Error(
        `[extkit test] Timed out waiting for extension service worker target${launched.extensionId ? ` (${launched.extensionId})` : ""}.`,
      );
    },
  };

  return {
    browser: build.browser,
    outDir: build.outDir,
    extensionId: launched.extensionId,
    debugPort,
    browserPid: launched.pid,
    openPage,
    waitForContentScript,
    serviceWorker,
    close: async () => {
      for (const fn of openCleanups) await fn();
      launched.kill();
    },
  };
}
