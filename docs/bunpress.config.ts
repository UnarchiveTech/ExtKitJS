import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const bunextPkgPath = join(import.meta.dir, "..", "package.json");
const docsPkgPath = join(import.meta.dir, "package.json");
const pkgVersion: string = existsSync(bunextPkgPath)
  ? JSON.parse(readFileSync(bunextPkgPath, "utf8")).version
  : JSON.parse(readFileSync(docsPkgPath, "utf8")).version;

const bunextPkg = { version: pkgVersion };

export default {
  name: "bunext",
  title: `bunext v${bunextPkg.version} — Bun-Native Web Extension Framework`,
  description:
    "Fast, batteries-included browser extension framework powered by Bun 1.4+ and oxc-parser.",
  theme: "vitepress",
  darkMode: "auto",
  search: {
    enabled: true,
    placeholder: "Search bunext docs...",
  },
  sitemap: {
    enabled: true,
    baseUrl: "https://bunext.dev",
  },
  robots: {
    enabled: true,
  },
  head: [
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:title", content: `bunext v${bunextPkg.version} — Bun-Native Web Extension Framework` }],
    [
      "meta",
      {
        property: "og:description",
        content:
          "Build, test, audit, and ship Chrome, Firefox, and Safari extensions 22.3x faster with Bun 1.4+ and oxc-parser.",
      },
    ],
    ["meta", { property: "og:image", content: "/social-preview.svg" }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  themeConfig: {
    siteTitle: `bunext v${bunextPkg.version}`,
    nav: [
      {
        text: "Guide",
        items: [
          { text: "Introduction", link: "/guide/introduction", description: "Why bunext & architecture" },
          { text: "Installation", link: "/guide/installation", description: "Quick start with Bun 1.4+" },
          { text: "Entrypoints & UI", link: "/guide/essentials/entrypoints", description: "File-based manifest & Shadow DOM" },
          { text: "Assets & URLs", link: "/guide/essentials/assets-and-urls", description: "Imports, ?url/?inline & WAR" },
          { text: "Manifest & Permissions", link: "/guide/essentials/manifest-and-permissions", description: "Generated keys & MV2/MV3 matrix" },
          { text: "Compatibility Matrix", link: "/guide/compatibility-matrix", description: "WXT, Plasmo & Extension.js parity" },
          { text: "Target Browsers", link: "/guide/essentials/target-browsers", description: "Chrome, Firefox, Safari, MV2/MV3" },
          { text: "Migrating from WXT", link: "/guide/migration-from-wxt", description: "bunext check & Vite escape hatch" },
          { text: "Benchmarks", link: "/guide/benchmarks", description: "24.8x faster builds vs WXT" },
        ],
      },
      {
        text: "Modules",
        items: [
          { text: "Storage", link: "/storage", description: "Typed browser.storage items" },
          { text: "i18n", link: "/i18n", description: "Type-safe _locales & messages" },
          { text: "W3C WebMCP", link: "/webmcp", description: "navigator.modelContext agent tools" },
          { text: "RPC & DNR", link: "/rpc-and-dnr", description: "*.rpc.ts & *.dnr.ts rulesets" },
          { text: "WebAssembly", link: "/wasm", description: "Rust/C++ .wasm + CSP + WAR" },
        ],
      },
      { text: "API", link: "/api/" },
      { text: "Examples", link: "/examples" },
    ],
    sidebar: {
      "/guide/": [
        {
          text: "Getting Started",
          items: [
            { text: "Introduction", link: "/guide/introduction" },
            { text: "Installation", link: "/guide/installation" },
            { text: "Project Structure", link: "/guide/essentials/project-structure" },
            { text: "Benchmarks", link: "/guide/benchmarks" },
          ],
        },
        {
          text: "Essentials",
          items: [
            { text: "Project Structure", link: "/guide/essentials/project-structure" },
            { text: "Entrypoints & Manifest", link: "/guide/essentials/entrypoints" },
            { text: "Assets & URLs", link: "/guide/essentials/assets-and-urls" },
            { text: "Manifest & Permissions", link: "/guide/essentials/manifest-and-permissions" },
            { text: "Target Browsers (MV2/MV3)", link: "/guide/essentials/target-browsers" },
            { text: "Configuration & Hooks", link: "/guide/essentials/configuration" },
            { text: "Frontend Frameworks", link: "/guide/essentials/frontend-frameworks" },
            { text: "Dev, Test, Audit & Pack", link: "/guide/essentials/dev-and-testing" },
          ],
        },
        {
          text: "Migration",
          items: [
            { text: "Migrating from WXT / Extension.js", link: "/guide/migration-from-wxt" },
            { text: "Compatibility Matrix", link: "/guide/compatibility-matrix" },
          ],
        },
      ],
      "/api/": [
        {
          text: "API Reference",
          items: [
            { text: "Overview & Exports", link: "/api/" },
            { text: "CLI Commands", link: "/api/#cli-commands" },
            { text: "bunext (Main)", link: "/api/#bunext-main-exports" },
            { text: "bunext/client", link: "/api/#bunextclient-exports" },
            { text: "bunext/frameworks", link: "/api/#bunextframeworks-exports" },
          ],
        },
      ],
      "/": [
        {
          text: "Built-in Modules",
          items: [
            { text: "Storage", link: "/storage" },
            { text: "Internationalization (i18n)", link: "/i18n" },
            { text: "W3C WebMCP", link: "/webmcp" },
            { text: "Typed RPC & DNR", link: "/rpc-and-dnr" },
            { text: "WebAssembly (.wasm)", link: "/wasm" },
          ],
        },
        {
          text: "Resources",
          items: [
            { text: "Examples & Recipes", link: "/examples" },
            { text: "API Reference", link: "/api/" },
            { text: "llms.txt", link: "/llms.txt" },
          ],
        },
      ],
    },
  },
};
