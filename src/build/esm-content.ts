// ESM content scripts that are built in the same `Bun.build()` as the HTML pages, so a framework used by the popup
// and by the content script is bundled once (a shared chunk) instead of twice.
import { basename, join, posix, relative } from "node:path";
import type { BuiltContentOutput } from "./manifest";
import type { DiscoveredEntrypoint, ResolvedExtkitConfig } from "../types";

/**
 * Content scripts that can join the HTML build: `format: "esm"`, not in the page's own world (a page has no
 * `chrome.runtime.getURL` to find the shared chunks), and not reading `import.meta.env.ENTRYPOINT` (the HTML build
 * has one value for it).
 */
export async function selectSharedEsmContent(
  entries: DiscoveredEntrypoint[],
  manifestVersion: 2 | 3,
  htmlEntryCount: number,
): Promise<DiscoveredEntrypoint[]> {
  const picked: DiscoveredEntrypoint[] = [];
  for (const entry of entries) {
    if (entry.format !== "esm") continue;
    if (manifestVersion === 3 && entry.world === "MAIN") continue;
    const code = await Bun.file(entry.inputPath).text().catch(() => "");
    if (code.includes("import.meta.env.ENTRYPOINT")) continue;
    picked.push(entry);
  }
  // One script on its own has nothing to share with.
  return htmlEntryCount > 0 || picked.length > 1 ? picked : [];
}

/** `from "./x.js"`, `import("/chunks/x.js")`: the build writes chunk imports from the output root (`publicPath: "/"`). */
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["'](\.{0,2}\/[^"']+?\.js)["']/g;

/**
 * Turns the outputs of the shared build into one `BuiltContentOutput` per content script and writes the small loader
 * the manifest points at. The loader imports the script's entry module; everything that module reaches (the entry,
 * its chunks, and the assets and public files its code or CSS names) becomes web-accessible, and nothing else.
 */
export async function finishSharedEsmContent(args: {
  config: ResolvedExtkitConfig;
  entries: DiscoveredEntrypoint[];
  outputs: Bun.BuildArtifact[];
  /** The `root` the build used, and whether an entry kept its folder (`[dir]/[name]`) or was named `[name]`. */
  root: string;
  keepDir: (entry: DiscoveredEntrypoint) => boolean;
  usedPublicAssets: Set<string>;
  emitted: string[];
}): Promise<BuiltContentOutput[]> {
  const { config, entries, outputs, root, keepDir, usedPublicAssets, emitted } = args;
  const rel = (abs: string) => relative(config.outDir, abs).replaceAll("\\", "/");
  const byRel = new Map(outputs.map((o) => [rel(o.path), o]));
  const texts = new Map<string, string>();
  const textOf = async (r: string) => {
    if (!texts.has(r)) texts.set(r, (await byRel.get(r)?.text()) ?? "");
    return texts.get(r)!;
  };

  const results: BuiltContentOutput[] = [];
  for (const entry of entries) {
    const inputRel = keepDir(entry) ? relative(root, entry.inputPath).replaceAll("\\", "/") : basename(entry.inputPath);
    const stem = inputRel.replace(/\.[^./]+$/, "");
    const entryRel = `${stem}.js`;
    if (!byRel.has(entryRel)) {
      throw new Error(`Content script "${entry.name}" (${entry.inputPath}) was not emitted by the build (expected ${entryRel}).`);
    }

    // Modules the entry reaches through relative imports.
    const reachable = new Set<string>([entryRel]);
    const queue = [entryRel];
    while (queue.length > 0) {
      const current = queue.pop()!;
      for (const m of (await textOf(current)).matchAll(IMPORT_RE)) {
        const spec = m[1]!;
        const next = spec.startsWith("/") ? posix.normalize(spec.slice(1)) : posix.normalize(posix.join(posix.dirname(current), spec));
        if (byRel.has(next) && !reachable.has(next)) {
          reachable.add(next);
          queue.push(next);
        }
      }
    }

    const css = byRel.has(`${stem}.css`) ? [`${stem}.css`] : [];
    let haystack = "";
    for (const r of [...reachable, ...css]) haystack += (await textOf(r)) + "\n";

    const assets = [...reachable];
    for (const [r, out] of byRel) {
      if (/\.(?:js|css|map|html)$/.test(r) || reachable.has(r)) continue;
      if (haystack.includes(basename(out.path))) assets.push(r);
    }
    for (const pub of usedPublicAssets) {
      if (haystack.includes(pub.replace(/^\//, ""))) assets.push(pub);
    }

    const loaderPath = join(config.outDir, "content-scripts", `${entry.name}.js`);
    await Bun.write(
      loaderPath,
      `(() => {\n  const api = globalThis.browser ?? globalThis.chrome;\n  import(api.runtime.getURL(${JSON.stringify(entryRel)}));\n})();\n`,
    );
    emitted.push(loaderPath);
    results.push({
      entry,
      js: [loaderPath],
      css: css.map((r) => join(config.outDir, r)),
      assets: [...new Set(assets)].map((r) => join(config.outDir, r)),
    });
  }
  return results;
}
