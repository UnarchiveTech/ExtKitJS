import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { type BunPlugin } from "bun";
import { loadOptional, type DefaultExport } from "./shared";

interface UnocssCoreApi {
  createGenerator(config: Record<string, unknown>): Promise<{ generate(code: string): Promise<{ css: string }> }>;
}
interface UnocssPresetApi extends DefaultExport {
  presetUno?: unknown;
}

/**
 * BunPlugin adapter for UnoCSS (`@unocss/core`).
 */
export function unocssPlugin(rootDir = process.cwd()): BunPlugin {
  return {
    name: "extkit-unocss",
    setup(builder) {
      builder.onResolve({ filter: /^(?:virtual:)?uno\.css$/ }, () => ({
        path: "virtual:uno.css",
        namespace: "extkit-unocss",
      }));
      builder.onLoad({ filter: /^(?:virtual:)?uno\.css$/, namespace: "extkit-unocss" }, async () => {
        const unocss = await loadOptional<UnocssCoreApi>("@unocss/core", rootDir);
        if (!unocss) {
          throw new Error("unocssPlugin requires `@unocss/core` to be installed.");
        }
        const absRoot = resolve(rootDir);
        let userUnoConfig: Record<string, unknown> = {};
        for (const cfgFile of ["uno.config.ts", "uno.config.mts", "uno.config.js", "uno.config.mjs"]) {
          const cfgPath = join(absRoot, cfgFile);
          if (existsSync(cfgPath)) {
            try {
              const mod = await import(cfgPath);
              userUnoConfig = (mod.default ?? mod ?? {}) as Record<string, unknown>;
            } catch { /* ignore */ }
            break;
          }
        }
        if (!userUnoConfig.presets) {
          const presetUno =
            (await loadOptional<UnocssPresetApi>("@unocss/preset-uno", rootDir)) ??
            (await loadOptional<UnocssPresetApi>("unocss/preset-uno", rootDir));
          if (presetUno) {
            const fn = presetUno.default ?? presetUno.presetUno ?? presetUno;
            if (typeof fn === "function") userUnoConfig = { ...userUnoConfig, presets: [fn()] };
          }
        }
        const generator = await unocss.createGenerator(userUnoConfig);
        const glob = new Bun.Glob("**/*.{ts,tsx,js,jsx,vue,svelte,html,md,mdx,astro}");
        const chunks: string[] = [];
        for await (const rel of glob.scan(absRoot)) {
          const norm = rel.replaceAll("\\", "/");
          if (
            norm.startsWith("node_modules/") ||
            norm.startsWith("dist/") ||
            norm.startsWith(".extension/") ||
            norm.startsWith(".extkit/") ||
            norm.startsWith(".git/") ||
            norm.startsWith("test/") ||
            norm.startsWith("tests/") ||
            norm.startsWith("bench/") ||
            norm.startsWith("examples/")
          ) {
            continue;
          }
          chunks.push(await Bun.file(join(absRoot, rel)).text());
        }
        const { css } = await generator.generate(chunks.join("\n"));
        return { contents: css, loader: "css" };
      });
    },
  };
}
