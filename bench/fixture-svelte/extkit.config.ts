import { defineConfig } from "extkitjs";
import { sveltePlugin } from "extkitjs/frameworks";

export default defineConfig({
  outDir: "dist-extkit/chrome-mv3",
  browser: "chrome",
  manifestVersion: 3,
  plugins: [sveltePlugin()],
  manifest: { name: "Svelte popup bench", version: "0.1.0", description: "A Svelte 5 popup of about 3 MB for bench:rebuild." },
} as never);
