// `extkit dev|start|preview`: split out of cli.ts.
import { browserFamily, launchExtensionBrowser, runExtension } from "../../browsers/browser";
import { buildExtension } from "../../build";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { loadConfig, saveProjectDefaults } from "../../config";
import { startDevServer } from "../../dev";
import { BACKGROUND_PAGE_PATH, PREVIEW_API_PATH, backgroundPageHtml, injectPreviewApi, loadPreviewOptions, previewApiScript } from "../../dev/preview-api";
import { parsePlasmoTargetSpec } from "../../compat/plasmo";
import type { BrowserTarget } from "../../types";
import type { CliContext } from "./context";
import { exitOnBinaryError } from "./context";

export async function runDev(ctx: CliContext): Promise<void> {
  const { targetDir, browser, browsersList, all, manifestVersion, open, port, chromiumBinary, geckoBinary, device, dropConsole, vendorVersion, saveDefaults, copyIgnore, compileIgnore } = ctx;
  if (saveDefaults) {
    const savedPath = await saveProjectDefaults(targetDir, {
      ...(browser ? { browser } : {}),
      ...(manifestVersion ? { manifestVersion } : {}),
      ...(vendorVersion ? { vendorVersion } : {}),
      ...(dropConsole ? { dropConsole: true } : {}),
      ...(copyIgnore.length > 0 ? { copyIgnore } : {}),
      ...(compileIgnore.length > 0 ? { compileIgnore } : {}),
    });
    console.log(`[extkit] Saved defaults to ${savedPath}`);
  }
  const browsers = await devBrowsers(targetDir, browsersList, all, browser);
  if (ctx.split) {
    if (browsers.length < 2) console.log("[extkit dev] --split shows one pane per browser, and there is only one browser here. Use -b chrome,firefox or --all.");
    else if (!process.stdin.isTTY || !process.stdout.isTTY) console.log("[extkit dev] --split needs a terminal (it draws on the screen and reads keys), so the browsers run with their logs interleaved.");
    else process.exit(await (await import("../split-view")).runSplitView(ctx.rawArgs, browsers.map((b) => b ?? "chrome"), { port, cliPath: Bun.argv[1]! }));
  }
  const servers: Array<{ stop: () => void }> = [];
  // Registered before the browsers start (starting one can take a while): Ctrl-C, `kill` and a closed terminal all stop
  // what has started so far. Waiting for the stops matters: they remove .extkit/control-session.json, which would
  // otherwise stay behind with a live token, pointing at a dead port.
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const stopped = Promise.allSettled(servers.map(async (dev) => dev.stop()));
    const giveUp = new Promise((resolve) => setTimeout(resolve, 3000));
    void Promise.race([stopped, giveUp]).then(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, shutdown);
  for (const [index, name] of browsers.entries()) {
    const dev = await startDevServer(targetDir, {
      browser: name,
      manifestVersion,
      open,
      // One fixed port cannot serve two browsers: count up from it.
      port: port === undefined ? undefined : port + index,
      device,
      chromiumBinary,
      geckoBinary,
    }).catch(exitOnBinaryError);
    servers.push(dev);
    console.log(
      `[extkit dev${browsers.length > 1 ? ` ${name}` : ""}] watching ${targetDir} (ws://127.0.0.1:${dev.port}/__extkit_reload)${
        dev.browserPid ? ` | browser pid ${dev.browserPid}` : ""
      }`,
    );
  }
  return;
}

/**
 * Which browsers `extkit dev` starts: `-b a,b` as given, `--all` for the browsers in the project's
 * `targets` (Safari is skipped with a note; chrome and firefox when none are set), else the one browser.
 */
export async function devBrowsers(
  targetDir: string,
  browsersList: BrowserTarget[],
  all: boolean,
  browser: BrowserTarget | undefined,
): Promise<Array<BrowserTarget | undefined>> {
  if (browsersList.length > 1) return browsersList;
  if (!all) return [browser];
  const specs = (await loadConfig(targetDir, {})).targets ?? [];
  for (const spec of specs) {
    if (parsePlasmoTargetSpec(spec)?.browser === "safari") {
      console.log(`[extkit] skipping ${spec}: Safari has no browser to start or zip here. Run "extkit safari" to make the Xcode project.`);
    }
  }
  const fromTargets = specs
    .map((spec) => parsePlasmoTargetSpec(spec)?.browser)
    .filter((b): b is BrowserTarget => !!b && b !== "safari");
  const list = [...new Set(fromTargets)];
  return list.length > 0 ? list : ["chrome", "firefox"];
}

export async function runStart(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, chromiumBinary, geckoBinary } = ctx;
  const cfg = await loadConfig(targetDir, { browser, manifestVersion });
  const built = await buildExtension(targetDir, { browser, manifestVersion, mode: "production" });
  const proc = await launchExtensionBrowser(cfg.rootDir, built.outDir, built.browser, undefined, {
    webExt: cfg.webExt,
    companionExtensions: cfg.companionExtensions,
    binary: browserFamily(built.browser) === "gecko" ? geckoBinary : chromiumBinary,
  }).catch(exitOnBinaryError);
  if (!proc) {
    await runExtension(built.outDir, { browser: built.browser });
  }
  return;
}

export async function runPreview(ctx: CliContext): Promise<void> {
  const { targetDir, browser, manifestVersion, port, json, fakeApi, previewStorage, previewLocale, previewMessages, previewBackground } = ctx;
  if (!fakeApi && (previewStorage || previewLocale || previewMessages || previewBackground)) {
    console.error("--storage, --messages, --background and --locale only apply with --fake-api.");
    process.exit(2);
  }
  // A folder that already is a build (`dist/chrome-mv3`) is served as it is; a project is built first.
  const isBuiltFolder =
    existsSync(join(targetDir, "manifest.json")) && !existsSync(join(targetDir, "entrypoints")) && !existsSync(join(targetDir, "src", "entrypoints"));
  const built = isBuiltFolder ? { outDir: targetDir } : await buildExtension(targetDir, { browser, manifestVersion, mode: "production" });
  if (isBuiltFolder) console.log(`[extkit preview] ${targetDir} has a manifest.json and no entrypoints, so it is served as a finished build (nothing was built).`);
  let apiScript: string | undefined;
  let backgroundHtml: string | undefined;
  if (fakeApi) {
    try {
      const previewOptions = loadPreviewOptions(built.outDir, { storageFile: previewStorage, locale: previewLocale, messagesFile: previewMessages, background: previewBackground });
      apiScript = previewApiScript(previewOptions);
      if (previewOptions.background?.pagePath === BACKGROUND_PAGE_PATH) backgroundHtml = injectPreviewApi(backgroundPageHtml(previewOptions.manifest));
    } catch (err) {
      console.error(`extkit preview: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    }
  }
  const outRoot = resolve(built.outDir);
  const srv = Bun.serve({
    hostname: "127.0.0.1",
    port: port ?? 0,
    async fetch(req) {
      const pathname = new URL(req.url).pathname;
      if (backgroundHtml && pathname === BACKGROUND_PAGE_PATH) return new Response(backgroundHtml, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (apiScript && pathname === PREVIEW_API_PATH) return new Response(apiScript, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
      const reqPath = decodeURIComponent(pathname).replace(/^\/+/, "") || "manifest.json";
      const path = resolve(outRoot, reqPath);
      if (path !== outRoot && !path.startsWith(outRoot + sep)) return new Response("Not found", { status: 404 });
      const file = Bun.file(path);
      if (await file.exists()) {
        if (apiScript && path.endsWith(".html")) return new Response(injectPreviewApi(await file.text()), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
        return new Response(file);
      }
      return new Response("Not found", { status: 404 });
    },
  });
  console.log(`[extkit preview] Serving ${built.outDir} at http://127.0.0.1:${srv.port}/`);
  if (apiScript) {
    console.log("[extkit preview] --fake-api: pages get a stand-in chrome/browser (storage, messaging between pages, i18n, alarms, action, permissions, tabs and more).");
    console.log(previewBackground ? "[extkit preview] --background: the background script runs in a hidden page, kept by the first open page. window.__extkitPreview shows what was called." : "[extkit preview] No background script runs (add --background to run it). window.__extkitPreview shows what was called.");
  }
  if (json) console.log(JSON.stringify({ outDir: built.outDir, url: `http://127.0.0.1:${srv.port}/` }, null, 2));
  return;
}
