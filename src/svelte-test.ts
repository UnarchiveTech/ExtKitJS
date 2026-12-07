import { sveltePlugin } from "./frameworks";

/**
 * Registers `sveltePlugin()` with `Bun.plugin()` so `.svelte` and `.svelte.ts`
 * components compile with `generate: "client"` inside `bun test`.
 *
 * Run Svelte DOM tests with:
 *   `bun test --conditions=browser --preload extkitjs/svelte-test`
 */
export function registerSvelteTestPlugin(rootDir = process.cwd()): boolean {
  if (typeof Bun === "undefined" || typeof Bun.plugin !== "function") return false;
  Bun.plugin(sveltePlugin(rootDir));
  return true;
}

registerSvelteTestPlugin();
