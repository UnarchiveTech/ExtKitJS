import { defineManifest } from "@crxjs/vite-plugin";

export default defineManifest({
  manifest_version: 3,
  name: "CRXJS Benchmark Fixture",
  version: "1.0.0",
  description: "Sample MV3 Chrome extension for CRXJS vs extkit benchmarking.",
  permissions: ["storage"],
  action: {
    default_popup: "src/popup.html",
  },
  background: {
    service_worker: "src/background.ts",
    type: "module",
  },
  content_scripts: [
    {
      matches: ["https://example.com/*"],
      js: ["src/content.ts"],
    },
  ],
});
