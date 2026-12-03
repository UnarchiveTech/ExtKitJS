import { defineConfig } from "../../src";

export default defineConfig({
  browser: "chrome",
  manifestVersion: 3,
  reactCompiler: true,
  manifest: {
    name: "Bunext React MV3 Port",
    permissions: ["storage"],
  },
});
