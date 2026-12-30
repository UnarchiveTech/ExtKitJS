import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildExtension } from "../../../src/index";

/**
 * Builds the extension and packages its popup UI + simulated browser-API adapter
 * into a standalone static website preview (`dist/web-demo/`).
 */
export async function buildWebDemo(
  rootDir = resolve(import.meta.dir, ".."),
  webOutDir = join(rootDir, "dist", "web-demo"),
): Promise<{ outDir: string; indexPath: string }> {
  const buildRes = await buildExtension(rootDir, { browser: "chrome", mode: "production" });
  await rm(webOutDir, { recursive: true, force: true });
  await mkdir(webOutDir, { recursive: true });

  const popupHtmlSrc = join(buildRes.outDir, "popup.html");
  if (!existsSync(popupHtmlSrc)) {
    throw new Error("Missing built popup.html in extension output.");
  }

  for (const dirName of ["chunks", "assets"]) {
    const srcSub = join(buildRes.outDir, dirName);
    if (existsSync(srcSub)) {
      await cp(srcSub, join(webOutDir, dirName), { recursive: true });
    }
  }

  const adapterRes = await Bun.build({
    entrypoints: [join(rootDir, "src", "web-adapter.ts")],
    outdir: webOutDir,
    format: "esm",
    target: "browser",
    naming: "web-adapter.js",
  });
  if (!adapterRes.success) {
    throw new Error("Failed to bundle web-adapter.ts for web demo.");
  }

  const rawHtml = await Bun.file(popupHtmlSrc).text();
  const previewHtml = rawHtml.replace(
    "</head>",
    '  <script type="module" src="./web-adapter.js"></script>\n  </head>',
  );
  const indexPath = join(webOutDir, "index.html");
  await Bun.write(indexPath, previewHtml);

  return { outDir: webOutDir, indexPath };
}

if (import.meta.main) {
  const res = await buildWebDemo();
  console.log(`Built static web-demo preview -> ${res.outDir}`);
}
