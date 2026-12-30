import { createBedframe } from "@bedframe/core";
import { chrome } from "../manifests/chrome";

export default createBedframe({
  browser: [chrome],
  extension: {
    type: "popup",
    pages: {
      popup: "src/pages/popup/index.html",
    },
  },
  development: {
    template: {
      config: {
        framework: "vanilla",
        language: "typescript",
        packageManager: "bun",
        style: { framework: "none" },
        lintFormat: false,
        tests: false,
        git: false,
        gitHooks: false,
        commitLint: false,
        changesets: false,
      },
    },
  },
});
