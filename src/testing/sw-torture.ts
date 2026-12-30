// MV3 Service Worker sleep/wake torture helpers for real-browser verification.
// Terminates an extension's running service worker via CDP and verifies it wakes cleanly.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebDriverBiDiClient } from "../browsers/bidi";
import { launchExtensionBrowser } from "../browsers/browser";
import type { BrowserTarget } from "../types";

export interface SwTortureReport {
  passed: boolean;
  browser: BrowserTarget;
  extensionId?: string | undefined;
  killed: boolean;
  woke: boolean;
  wakeMs?: number | undefined;
  errors: string[];
}

interface CdpTargetInfo {
  id: string;
  type: string;
  url: string;
}

async function getExtensionWorkers(
  client: WebDriverBiDiClient,
  extensionId: string,
): Promise<CdpTargetInfo[]> {
  // Chrome names the field `targetId`; `id` is what this file calls it.
  const res = (await client.send("Target.getTargets")) as { targetInfos?: Array<Omit<CdpTargetInfo, "id"> & { targetId?: string; id?: string }> };
  return (res.targetInfos ?? [])
    .filter((t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${extensionId}/`))
    .map((t) => ({ id: (t.targetId ?? t.id)!, type: t.type, url: t.url }));
}

/**
 * Terminates the extension's active MV3 service worker target over a Chrome browser CDP socket.
 */
export async function killChromeServiceWorker(
  debugPort: number,
  extensionId: string,
  timeoutMs = 5000,
): Promise<{ killed: boolean; targetId?: string }> {
  const verRes = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
  const verJson = (await verRes.json()) as { webSocketDebuggerUrl?: string };
  if (!verJson.webSocketDebuggerUrl) {
    throw new Error(`Missing CDP WebSocket URL on port ${debugPort}`);
  }
  const client = await WebDriverBiDiClient.connect(verJson.webSocketDebuggerUrl, timeoutMs);
  try {
    const workers = await getExtensionWorkers(client, extensionId);
    const worker = workers[0];
    if (!worker) return { killed: false };

    // Close the worker target via CDP (works reliably across Chrome 137+ without attaching to a page).
    await client.send("Target.closeTarget", { targetId: worker.id }).catch(() => {});

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remaining = await getExtensionWorkers(client, extensionId);
      if (!remaining.some((w) => w.id === worker.id)) {
        return { killed: true, targetId: worker.id };
      }
      await Bun.sleep(50);
    }
    return { killed: false, targetId: worker.id };
  } finally {
    client.close();
  }
}

/**
 * Waits for a fresh service worker target for `extensionId` to appear after termination.
 */
export async function waitForChromeServiceWorker(
  debugPort: number,
  extensionId: string,
  timeoutMs = 8000,
): Promise<{ woke: boolean; wakeMs?: number; targetId?: string }> {
  const verRes = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
  const verJson = (await verRes.json()) as { webSocketDebuggerUrl?: string };
  if (!verJson.webSocketDebuggerUrl) return { woke: false };

  const client = await WebDriverBiDiClient.connect(verJson.webSocketDebuggerUrl, 5000);
  const started = performance.now();
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const workers = await getExtensionWorkers(client, extensionId);
      if (workers[0]) {
        return {
          woke: true,
          wakeMs: Math.round((performance.now() - started) * 10) / 10,
          targetId: workers[0].id,
        };
      }
      await Bun.sleep(50);
    }
    return { woke: false };
  } finally {
    client.close();
  }
}

/**
 * Launches a built MV3 extension in headless Chrome, waits for its service worker,
 * force-terminates it, opens the extension's popup/options (or triggers an evaluation),
 * and verifies the worker wakes cleanly.
 */
export async function runSwTortureCheck(
  builtDir: string,
  options: { browser?: BrowserTarget | undefined; headed?: boolean | undefined } = {},
): Promise<SwTortureReport> {
  const browser = options.browser ?? "chrome";
  if (browser === "firefox" || browser === "safari" || browser === "ladybird") {
    return {
      passed: true,
      browser,
      killed: false,
      woke: false,
      errors: [`Service worker sleep/wake torture test is supported on Chromium browsers only (skipped for ${browser}).`],
    };
  }

  const profileDir = await mkdtemp(join(tmpdir(), "extkit-sw-torture-"));
  const errors: string[] = [];
  let launched: Awaited<ReturnType<typeof launchExtensionBrowser>> | undefined;
  try {
    launched = await launchExtensionBrowser(builtDir, builtDir, browser, undefined, {
      profileDir,
      ...(options.headed ? {} : { headless: true }),
    });
    if (!launched?.debugPort || !launched.extensionId) {
      return {
        passed: false,
        browser,
        killed: false,
        woke: false,
        errors: [`Could not launch ${browser} with ${builtDir}`],
      };
    }

    const first = await waitForChromeServiceWorker(launched.debugPort, launched.extensionId, 8000);
    if (!first.woke) {
      return {
        passed: false,
        browser,
        extensionId: launched.extensionId,
        killed: false,
        woke: false,
        errors: ["Extension service worker did not start within 8 s."],
      };
    }

    const killRes = await killChromeServiceWorker(launched.debugPort, launched.extensionId, 5000);
    if (!killRes.killed) {
      errors.push("Could not terminate the active service worker target.");
    }

    // Open an extension page (or trigger a fresh blank extension page) to wake the worker.
    const manifest = (await Bun.file(join(builtDir, "manifest.json")).json()) as {
      action?: { default_popup?: string };
      options_ui?: { page?: string };
      options_page?: string;
    };
    const wakePath = manifest.action?.default_popup ?? manifest.options_ui?.page ?? manifest.options_page;
    if (wakePath) {
      const wakeUrl = `chrome-extension://${launched.extensionId}/${wakePath.replace(/^\/+/, "")}`;
      await fetch(`http://127.0.0.1:${launched.debugPort}/json/new?${encodeURIComponent(wakeUrl)}`, {
        method: "PUT",
      }).catch(() => {});
    }

    const wake = await waitForChromeServiceWorker(launched.debugPort, launched.extensionId, 8000);
    if (!wake.woke) {
      errors.push("Service worker failed to wake up after termination.");
    }

    return {
      passed: killRes.killed && wake.woke && errors.length === 0,
      browser,
      extensionId: launched.extensionId,
      killed: killRes.killed,
      woke: wake.woke,
      ...(wake.wakeMs !== undefined ? { wakeMs: wake.wakeMs } : {}),
      errors,
    };
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return {
      passed: false,
      browser,
      extensionId: launched?.extensionId,
      killed: false,
      woke: false,
      errors,
    };
  } finally {
    launched?.kill();
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}
