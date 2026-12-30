import { isPackageInstalled, resolveInstalled } from "../util/installed";
import type { BunPlugin } from "bun";
import { tailwindMajor, tailwindPlugin } from "./tailwind";
import { vuePlugin } from "./vue";
import { sveltePlugin } from "./svelte";
import { solidPlugin } from "./solid";
import { unocssPlugin } from "./unocss";

/**
 * Auto-detects Vue (`@vue/compiler-sfc`), Svelte (`svelte/compiler`) or Solid (`solid-js` + `babel-preset-solid`) in `rootDir`
 * when not already registered in `existingPlugins`.
 */
export function loadAutoFrameworkPlugins(
  rootDir: string,
  existingPlugins: BunPlugin[] = [],
): BunPlugin[] {
  const names = new Set(existingPlugins.map((p) => p.name));
  const auto: BunPlugin[] = [];
  if (!names.has("extkit-vue")) {
    try {
      resolveInstalled("@vue/compiler-sfc", rootDir);
      auto.push(vuePlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-svelte")) {
    try {
      resolveInstalled("svelte/compiler", rootDir);
      auto.push(sveltePlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-solid")) {
    // Solid's JSX needs its own Babel preset; without it the default (React) JSX transform would be used.
    try {
      resolveInstalled("solid-js", rootDir);
      resolveInstalled("babel-preset-solid", rootDir);
      resolveInstalled("@babel/core", rootDir);
      auto.push(solidPlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-unocss")) {
    try {
      resolveInstalled("@unocss/core", rootDir);
      auto.push(unocssPlugin(rootDir));
    } catch { /* ignore */ }
  }
  if (!names.has("extkit-tailwind")) {
    let hasTw = false;
    try {
      resolveInstalled("bun-plugin-tailwind", rootDir);
      hasTw = true;
    } catch { /* ignore */ }
    if (!hasTw) {
      try {
        resolveInstalled("@tailwindcss/postcss", rootDir);
        auto.push(tailwindPlugin(rootDir));
        hasTw = true;
      } catch { /* ignore */ }
    }
    if (!hasTw) {
      try {
        resolveInstalled("@tailwindcss/node", rootDir);
        auto.push(tailwindPlugin(rootDir));
        hasTw = true;
      } catch { /* ignore */ }
    }
    if (!hasTw && tailwindMajor(rootDir) === 3 && isPackageInstalled("postcss", rootDir)) {
      auto.push(tailwindPlugin(rootDir));
    }
  }
  return auto;
}
