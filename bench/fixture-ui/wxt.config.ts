import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  outDir: "dist-wxt",
  manifest: { name: "UI Bench", version: "0.1.0", description: "Content script UI fixture for bench:runtime." },
});
