// Final steps before the output swap: dev-only client injection, public assets and icons, and the manifest.
// Split out of build.ts.
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { copyStaticAssets } from "./assets";
import type { BuildOptions } from "./index";
import type { DnrRuleResource } from "./dnr";
import type { BuildPassState } from "./pass-context";
import { createDevControlSnippet, createDevReloadClientScript, createDevReloadSnippet } from "../dev/snippets";
import { generateIcons } from "./icons";
import { DEV_CONTENT_REGISTRATIONS_FILE, canRegisterContentScripts, devContentRegistrations, generateManifest, readPackageMeta } from "./manifest";
import type { ExtkitContext, ResolvedExtkitConfig } from "../types";

async function ensureDevExtensionKey(rootDir: string): Promise<string> {
  const keyPath = join(rootDir, ".extkit", "dev-key.txt");
  if (existsSync(keyPath)) {
    const existing = (await Bun.file(keyPath).text()).trim();
    if (existing) return existing;
  }
  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const keyB64 = Buffer.from(publicKey).toString("base64");
  await mkdir(join(rootDir, ".extkit"), { recursive: true });
  await Bun.write(keyPath, keyB64 + "\n");
  return keyB64;
}

/**
 * Dev builds only: appends the reload and control clients to the background script, writes the page reload
 * script, and adds it to every HTML page. Passes that were restored from cache are not touched again.
 */
export async function injectDevClients(input: {
  config: ResolvedExtkitConfig;
  options: Pick<BuildOptions, "devReloadPort" | "devControlUrl" | "devControlToken">;
  state: BuildPassState;
}): Promise<void> {
  const { config, options, state } = input;
  if (state.backgroundFile && options.devReloadPort && !state.skippedPasses.includes("background")) {
    const existing = await Bun.file(state.backgroundFile).text();
    await Bun.write(state.backgroundFile, existing + createDevReloadSnippet(options.devReloadPort));
  }

  if (state.backgroundFile && options.devControlUrl && !state.skippedPasses.includes("background")) {
    const existing = await Bun.file(state.backgroundFile).text();
    await Bun.write(state.backgroundFile, existing + createDevControlSnippet(options.devControlUrl, options.devControlToken));
  }

  if (options.devReloadPort) {
    const reloadScriptPath = join(config.outDir, "extkit-reload.js");
    await Bun.write(reloadScriptPath, createDevReloadClientScript(options.devReloadPort));
    state.emittedOutputs.push(reloadScriptPath);

    const uiReloadTag = `<script src="/extkit-reload.js"></script>`;
    await Promise.all(
      [...Object.values(state.htmlFiles), ...state.unlistedHtmlFiles].map(async (htmlPath) => {
        if (!htmlPath) return;
        const html = await Bun.file(htmlPath).text();
        if (!html.includes("extkit-reload.js")) {
          await Bun.write(htmlPath, html.replace("</body>", `${uiReloadTag}</body>`));
        }
      }),
    );
  }
}

/** Copies public assets, generates icons, builds the manifest, runs its hooks and writes `manifest.json` to the stage dir. */
export async function writeAssetsAndManifest(input: {
  config: ResolvedExtkitConfig;
  options: Pick<BuildOptions, "devReloadPort">;
  state: BuildPassState;
  stageDir: string;
  dnrRuleResources: DnrRuleResource[];
  extkitCtx: ExtkitContext;
}): Promise<{ manifest: ReturnType<typeof generateManifest>; assetsAndIconsMs: number; manifestMs: number; dynamicContentScripts: boolean }> {
  const { config, options, state, stageDir, dnrRuleResources, extkitCtx } = input;
  const tAssetsStart = performance.now();
  const prePublicSet = new Set(state.emittedOutputs.map((p) => relative(config.outDir, p).replaceAll("\\", "/")));
  const [staticAssets, icons, pkgMeta] = await Promise.all([
    copyStaticAssets(
      config.srcDir,
      config.outDir,
      config.rootDir,
      config.i18n?.localesDir,
      config.copyIgnore,
      config.i18n?.pruneUnused ?? false,
      config.publicDir,
    ),
    generateIcons(config.srcDir, config.outDir, { publicDir: config.publicDir }),
    readPackageMeta(config.rootDir),
  ]);
  const assetsAndIconsMs = Math.round((performance.now() - tAssetsStart) * 100) / 100;
  for (const copied of staticAssets.copiedFiles) {
    const rel = relative(config.outDir, copied).replaceAll("\\", "/");
    if (prePublicSet.has(rel)) {
      console.warn(`[extkit] Warning: public/ asset "${rel}" overwrote an emitted build output.`);
    }
  }
  // Hooks (and modules) see the folder being written, and may add files to the list.
  const stageCtx: ExtkitContext = { ...extkitCtx, config };
  await config.hooks["build:publicAssets"]?.(stageCtx, staticAssets.copiedFiles);
  state.emittedOutputs.push(...staticAssets.copiedFiles);
  if (icons) {
    for (const rel of Object.values(icons)) {
      state.emittedOutputs.push(join(config.outDir, rel));
    }
  }
  const devKey = options.devReloadPort && !config.manifest.key
    ? await ensureDevExtensionKey(config.rootDir)
    : undefined;
  const tManifestStart = performance.now();
  // Chromium dev builds register the content scripts at run time (the dev client reads this file), so a saved content script
  // needs no extension reload. Firefox, Safari and builds that use `include_globs` or `match_about_blank` keep them in the manifest.
  const dynamicContentScripts =
    Boolean(options.devReloadPort) &&
    config.manifestVersion === 3 &&
    ["chrome", "edge", "opera"].includes(config.browser) &&
    canRegisterContentScripts(state.contentOutputs);
  if (dynamicContentScripts) {
    const registrationsPath = join(config.outDir, DEV_CONTENT_REGISTRATIONS_FILE);
    await Bun.write(registrationsPath, JSON.stringify(devContentRegistrations(config, state.contentOutputs)));
    state.emittedOutputs.push(registrationsPath);
  }
  const manifest = generateManifest({
    config,
    backgroundFile: state.backgroundFile,
    backgroundModule: state.backgroundModule,
    htmlFiles: state.htmlFiles,
    unlistedHtmlFiles: state.unlistedHtmlFiles,
    unlistedJsFiles: state.unlistedJsFiles,
    contentOutputs: state.contentOutputs,
    icons,
    defaultLocale: staticAssets.defaultLocale,
    hasWasm: state.hasWasm,
    isDev: Boolean(options.devReloadPort),
    dynamicContentScripts,
    devKey,
    dnrRuleResources,
    pkgMeta,
  });

  await config.hooks["build:manifestGenerated"]?.(manifest, config, stageCtx);

  const stagedManifestPath = join(stageDir, "manifest.json");
  await Bun.write(stagedManifestPath, JSON.stringify(manifest, null, 2) + "\n");
  state.emittedOutputs.push(stagedManifestPath);
  const manifestMs = Math.round((performance.now() - tManifestStart) * 100) / 100;
  return { manifest, assetsAndIconsMs, manifestMs, dynamicContentScripts };
}
