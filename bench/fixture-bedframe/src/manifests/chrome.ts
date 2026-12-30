import { createManifest } from "@bedframe/core";

export const chrome = createManifest(
  {
    name: "Bedframe Benchmark",
    version: "1.0.0",
    description: "Sample MV3 extension for Bedframe vs ExtKit benchmarking.",
    manifest_version: 3,
    permissions: ["storage"],
    action: {
      default_popup: "src/pages/popup/index.html",
    },
    background: {
      service_worker: "src/scripts/background.ts",
      type: "module",
    },
  },
  "chrome",
);
